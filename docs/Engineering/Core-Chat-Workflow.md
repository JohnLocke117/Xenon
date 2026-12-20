# Core Chat Workflow

Xenon stores personal conversations in PostgreSQL. A **chat** owns a message tree and points to the selected leaf. A **message** is a node in that tree. A **generation run** records one attempt to produce an assistant message. Separating the transcript from execution state lets Xenon reopen a chat, show a stopped or failed reply, and add branch controls later without changing how messages are stored.

## Resource identifiers and ownership

Public IDs use `<prefix>_<UUIDv7 in 32 lowercase hexadecimal characters>`. For example, `chat_01988150ab0070008000000000000001` identifies a chat. The UUID has no hyphens in the public representation. The shared helper generates UUIDv7 values, formats typed IDs, and validates the expected prefix, canonical spelling, version, and variant when parsing. [Resource ID helper](../../backend/src/db/resource_id.py)

| Prefix | Identifies | PostgreSQL storage |
| --- | --- | --- |
| `chat_` | A personal conversation | Native UUID shared by its `resource` and `chat` rows |
| `msg_` | A user or assistant message | Native UUID in `message` |
| `run_` | A generation attempt | Native UUID in `generation_run` |
| `user_`, `pat_` | Existing Xenon accounts and personal access token records | Existing string columns with typed IDs |

The `resource` registry owns the common identity, kind, owner, and timestamps for independently managed resources. `chat` is its first kind. Messages and runs have public IDs and inherit access and lifecycle from their chat. Future resource kinds can use the same convention, such as `doc_`, `file_`, or `art_`, when their domains are introduced.

FastAPI resolves a Xenon principal from a Keycloak access token or personal access token. Every chat lookup is scoped to the caller through the registry. Message paths, run IDs, and pagination cursors stay within that authorized chat. The account-deletion barrier prevents new chat creation and run admission once deletion starts. [Authentication dependencies](../../backend/src/api/public/deps.py) · [Resource ownership](../../backend/src/services/resources.py)

## Conversation and storage model

| Table | Responsibility |
| --- | --- |
| `resource` | Stores the native resource ID, kind, and owner. The owner references `users.user_id`. |
| `chat` | Stores the title, selected `leaf_id`, archive state, last activity, and revision. The optional `default_model` column is reserved for future per-chat defaults. Provider selection currently comes from backend settings. |
| `message` | Stores the chat ID, parent ID, role, and ordered JSONB content parts. A null parent attaches the message to the chat’s implicit root. |
| `generation_run` | Stores input and output message references, the actual context message IDs, provider and model, effective settings, status, and finish reason. It also records usage, cost, timings, safe error details, the idempotency key and request fingerprint, cancellation requests, and lease expiry. |

Every row has creation and update timestamps. Ownership foreign keys cascade from the user through the registry and chat to messages and runs. Composite foreign keys enforce same-chat message relationships for parents, the selected leaf, and run input and output. The database rejects a node that names itself as parent. The message-writing service only adds nodes whose parent already exists and never reparents an existing node, which prevents cycles in the supported write path. A unique output-message reference gives each assistant placeholder one run. [SQLAlchemy models](../../backend/src/db/models/chat.py) · [Alembic migration](../../backend/alembic/versions/c18aa342b5fe_persistent_chat.py)

Indexes support resource lookups by owner and kind, chat ordering by activity, child lookups by chat and parent, and recovery by active lease expiry. The database also enforces unique idempotency keys within a chat.

A normal turn extends the selected path by two nodes. The assistant placeholder becomes the selected leaf when the turn is committed.

```text
Chat (implicit root)
└── User message
    └── Assistant message  ← selected leaf and run output
```

History follows parent links from the selected leaf or an explicitly requested leaf. Each page is returned in chronological order. The cursor keeps older pages anchored to the original leaf if the chat advances. The schema also supports adding a sibling assistant message on regeneration, a sibling user message on edit, and changing the leaf on branch selection. Those write operations and UI controls are deferred.

Content parts currently use `{"type":"text","text":"…"}` for user input and `{"type":"markdown","text":"…"}` for assistant output. Parent links and user content are immutable after acceptance. Assistant content can be checkpointed while its run is active and becomes immutable when the run ends. Future parts can use typed resource references for attachments and artifacts, with binary content held in the corresponding storage system.

The run is the source of truth for assistant status. Its effective settings snapshot contains only allowlisted provider settings. Usage and cost can be absent if the provider did not report them. Mock usage is marked as simulated.

## API and web boundaries

The dashboard calls the same-origin Next.js routes under `/api/chats`. The proxy resolves the server-side session, validates the origin for mutations, bounds JSON request bodies, and forwards the stream and concurrency headers. Direct clients use the bearer-authenticated Nginx gateway. FastAPI serves the versioned resource API and owns database writes and provider execution. [Next.js proxy](../../web/src/app/api/chats/[[...segments]]/route.ts) · [Nginx configuration](../../infra/nginx/api.conf) · [FastAPI routes](../../backend/src/api/public/routers/chat.py)

The paths below are relative to `/api/v1`.

| Method and path | Behavior |
| --- | --- |
| `POST /chats` | Create a personal chat. Returns `201` with metadata, `Location`, and an `ETag`. |
| `GET /chats` | List chats by descending activity time and ID. Supports cursor pagination and `archive=active`, `archived`, or `all`. |
| `GET /chats/{chat_id}` | Return metadata, selected leaf, and the current revision as an `ETag`. |
| `PATCH /chats/{chat_id}` | Rename, archive, or restore a chat. Send the current ETag in `If-Match`. A missing precondition returns `428`, and an outdated one returns `412`. |
| `DELETE /chats/{chat_id}` | Hard-delete an idle chat. Returns `204` after the registry row, chat, messages, and runs have been removed in one transaction. |
| `GET /chats/{chat_id}/messages` | Read the selected path, or pass `leaf_id` to read another path in that chat. Use `next_cursor` to request older messages. |
| `POST /chats/{chat_id}/runs` | Submit a new user turn against the expected leaf. A new attempt returns SSE. An exact replay returns the original run as JSON. |
| `GET /chats/{chat_id}/runs/{run_id}` | Read the durable run status and its message references. |
| `PUT /chats/{chat_id}/runs/{run_id}/cancellation` | Idempotently request Stop and return the current run state. |

Chat and history lists use `limit` and opaque cursors. An inaccessible chat or run returns `404`. An active generation blocks another send, a change to archive state, or hard deletion with `409`. An archived chat can be read but must be restored before sending. Application errors use Problem Details with machine-readable codes.

### Submitting a turn

Send a stable `Idempotency-Key` header and the leaf from the most recent history read. Use explicit `null` for an empty chat.

```json
{
  "expected_leaf_id": null,
  "content": [
    { "type": "text", "text": "Help me organize my notes." }
  ]
}
```

Under the chat row lock, FastAPI checks for a matching key before checking the leaf. This allows an exact retry even though the original request already moved the leaf. A reused key with different input returns `409 idempotency_conflict`. A mismatched leaf returns `409 stale_leaf`, so a client can refresh the path before starting a new submission. A partial unique index on pending and running runs enforces one active attempt per chat across API processes.

## Generation lifecycle and SSE

1. **Accept.** Authorize the chat and atomically insert the user message, assistant placeholder, and pending run. Save the effective provider settings, select the placeholder as the leaf, and commit before opening the stream.
2. **Build model context.** Walk from the run’s recorded input leaf. Include user turns and completed assistant replies, and omit failed, cancelled, and interrupted assistant output. Scan up to 80 recent nodes and send up to 40 eligible messages, keeping the new user turn. Store the ordered context IDs on the run. The provider adapter consumes this prepared context using the saved provider configuration.
3. **Stream and checkpoint.** Send `accepted` with durable IDs, then `delta` events with generated text. Keep the output buffer in memory and checkpoint it to PostgreSQL on the configured interval, renewing the run’s lease and checking for cancellation. SSE comments keep idle connections open while the provider works. Provider execution and socket delivery happen outside database transactions.
4. **Finalize.** Save the final or partial text and terminal run state together. Then send `terminal` with the persisted run. A provider failure after acceptance appears in the terminal run’s `problem` field. If Xenon cannot confirm terminal persistence, it sends an `error` event and the client can read durable state. Request failures before acceptance return HTTP Problem Details.

| State | Meaning |
| --- | --- |
| `pending` | The turn is durable and is waiting for execution to start. |
| `running` | The request owns the active lease and is executing the provider. |
| `completed` | The provider finished. An empty reply or a length-limited reply can still be complete. |
| `failed` | The accepted run ended with a problem, including provider failure or a generation deadline. |
| `cancelled` | A cancellation request took effect, or the server detected that the streaming client disconnected. |
| `interrupted` | The run lost its lease before it could finalize, for example after an API process restart. |

Both pending and running runs can end before output arrives. A committed Stop request takes precedence if finalization has yet to commit. The existing request stops the provider and makes a final save. When a process disappears, the recovery sweep marks expired active runs interrupted and releases the chat for new turns. It preserves the last committed checkpoint. Text generated since that checkpoint can be lost in an abrupt crash.

The dashboard renders assistant Markdown with Streamdown, uses durable message IDs after acceptance, and reloads saved history after an early EOF or page refresh. It polls history while a saved run is still active. Execution is request-scoped, so reopening a conversation reads committed output and status without reattaching to the original stream. [Run service](../../backend/src/services/chat_runs.py) · [Streaming service](../../backend/src/services/generation.py) · [Dashboard conversation](../../web/src/app/dashboard/conversation.tsx)

## Deployment and verification

The FastAPI startup command applies the Alembic migration before serving traffic. The chat schema is additive. The retired snapshot-based `/api/v1/chat` endpoint stored its transcript in the browser page, so there is no database conversation data to backfill. Account deletion uses the same ownership cascade as hard chat deletion. Archive is reversible metadata. A recoverable trash or soft-delete workflow is deferred.

For local verification, enable `LLM_PROVIDER=mock` and `MOCK_LLM_FIXTURE=mixed` in `backend/.env`, then restart FastAPI. Create a chat, send a turn, reopen its saved URL, and continue the conversation. Use `MOCK_LLM_SCENARIO=slow_stream` to stop a reply after text arrives. Reload to verify the partial text is saved, then delete the chat and verify its URL no longer opens it. The default run deadline, checkpoint interval, and lease are 180, 2, and 30 seconds. The mock provider uses the same interface as future adapters. [Mock settings and scenarios](../../README.md#local-chat-generation)

The backend tests exercise real PostgreSQL constraints and run transitions when `XENON_CHAT_TEST_DSN` points to a disposable database. The full integration suite also verifies authentication, SSE through the Next.js proxy, Stop, PAT replay through Nginx, and hard deletion. [PostgreSQL chat tests](../../backend/tests/test_chat_postgres.py) · [End-to-end integration](../../tests/auth_integration.py)

Workspace ownership, branch controls, multimodal parts, real providers, background execution, and resumable streams remain future work. The current implementation runs within Xenon’s modular monolith using FastAPI, Next.js, and PostgreSQL.
