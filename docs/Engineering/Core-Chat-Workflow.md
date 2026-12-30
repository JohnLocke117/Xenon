# Core Chat Workflow

Xenon stores personal conversations in PostgreSQL. A **chat** owns a message tree and points to the selected leaf. A **message** is a node in that tree. A **generation run** records one attempt to produce an assistant message. Separating the transcript from execution state lets Xenon reopen a chat, show a stopped or failed reply, and switch between alternate conversation paths.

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
| `chat` | Stores the title, selected `leaf_id`, archive state, last activity, and revision. The optional `default_model` column is reserved for future per-chat defaults. Provider selection comes from the account’s active model configuration. |
| `message` | Stores the chat ID, parent ID, role, and ordered JSONB content parts. A null parent attaches the message to the chat’s implicit root. |
| `branch_resume` | Remembers the last viewed leaf for each message version at a fork. |
| `generation_run` | Stores input and output message references, the selected context message IDs, versioned context diagnostics, provider and model, effective settings, status, and finish reason. It also records usage, cost, timings, safe error details, the idempotency key and request fingerprint, cancellation requests, and lease expiry. |

Every row has creation and update timestamps. Ownership foreign keys cascade from the user through the registry and chat to messages, runs, and saved branch positions. Composite foreign keys enforce same-chat message relationships for parents, the selected leaf, run input and output, and saved branch positions. The database rejects a node that names itself as parent. The message-writing service only adds nodes whose parent already exists and never reparents an existing node, which prevents cycles in the supported write path. A unique output-message reference gives each assistant placeholder one run. [SQLAlchemy models](../../backend/src/db/models/chat.py) · [Chat migration](../../backend/alembic/versions/c18aa342b5fe_persistent_chat.py) · [Branch resume migration](../../backend/alembic/versions/ede10add8c06_branch_resume.py)

Indexes support resource lookups by owner and kind, chat ordering by activity, child lookups by chat and parent, branch positions by chat and leaf, and recovery by active lease expiry. A regular send extends the current leaf without creating a fork. It advances only the branch positions that point to the previous leaf, using the index on `(chat_id, leaf_id)`. Edits, regenerations, and branch switches walk the affected paths to remember the continuations on each side of a fork. The database also enforces unique idempotency keys within a chat. [Branch lookup index migration](../../backend/alembic/versions/c2bd5afb6589_index_branch_resume_leaf.py)

A normal turn extends the selected path by two nodes. The assistant placeholder becomes the selected leaf when the turn is committed.

```text
Chat (implicit root)
└── User message
    └── Assistant message  ← selected leaf and run output
```

History follows parent links from the selected leaf or an explicitly requested leaf. Each page is returned in chronological order. The cursor keeps older pages anchored to the original leaf if the chat advances. Messages that share the same parent and role are versions of the same turn, including original and edited first prompts under the implicit root. The history API returns the current version number, total, and adjacent version IDs. The dashboard shows previous and next controls beside messages that have alternatives.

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
| `DELETE /chats/{chat_id}` | Hard-delete an idle chat. Returns `204` after the registry row, chat, messages, runs, and branch positions have been removed in one transaction. |
| `PUT /chats/{chat_id}/selection` | Select an alternate message version and reopen its last viewed continuation. Returns updated chat metadata and ETag. |
| `GET /chats/{chat_id}/messages` | Read the selected path, or pass `leaf_id` to read another path in that chat. Use `next_cursor` to request older messages. |
| `POST /chats/{chat_id}/runs` | Send a new turn, edit a user message, or regenerate an assistant reply against the expected leaf. A new attempt returns SSE. An exact replay returns the original run as JSON. |
| `GET /chats/{chat_id}/runs/{run_id}` | Read the durable run status and its message references. |
| `PUT /chats/{chat_id}/runs/{run_id}/cancellation` | Idempotently request Stop and return the current run state. |

Chat and history lists use `limit` and opaque cursors. An inaccessible chat or run returns `404`. An active generation blocks a new run, a change of branch or archive state, and hard deletion with `409`. Archived chats support history reads and branch navigation. Restore a chat to send, edit, or regenerate. Application errors use Problem Details with machine-readable codes.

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

### Editing, regenerating, and switching versions

- **Regenerate** sends `operation: "regenerate"`, `target_message_id` for the assistant reply, and `expected_leaf_id` to the run endpoint with an idempotency key. Xenon creates a sibling assistant message under the original user prompt and streams the reply on the new path.
- **Save and generate** sends `operation: "edit"`, the user message ID as `target_message_id`, replacement text in `content`, and the expected leaf. Xenon adds a sibling user message and a new assistant placeholder, then streams a reply from the edited prompt.

Both operations can target earlier messages on the current path. Regeneration also works for failed or stopped replies. The source path and its follow-up turns remain saved, and the new reply uses context from the new branch up through its input message. An exact replay recovers the original run. Reusing the key with a different operation, target, or input returns a conflict.

Use the previous and next controls beside a message to switch versions. The dashboard sends `version_id` and `expected_leaf_id` to the selection endpoint. Xenon reopens the last viewed continuation under that version, even when another continuation was created more recently. If there is no saved position, Xenon opens the newest descendant leaf, or the version itself if it has no descendants.

Switching records the previous and selected paths in the same transaction and makes no provider call. A request for a version already on the selected path returns the current metadata and ETag without changing the selection. A request to actually change paths with a stale expected leaf returns `409 stale_leaf`. The dashboard preserves the composer draft and moves keyboard focus to the selected version controls when they are visible, or to the conversation when they fall outside the loaded page.

## Generation lifecycle and SSE

1. **Accept.** Authorize the chat and atomically save the assistant placeholder and pending run. Send and edit also insert a user message. Regeneration reuses the original user message. Save the effective provider settings, snapshot account instructions in memory, select the placeholder as the leaf, and commit before opening the stream.
2. **Build model context.** Resolve limits for the admitted model outside database locks. Walk up to 80 nodes from the recorded input leaf, reserve space for output and account instructions, and include up to 40 conversation messages. Keep the current request and fit the newest eligible earlier turns as space permits. Include assistant replies only when completed and paired with their input. Store selected IDs and redacted budget metadata, then hand the prepared request to the provider adapter. See [Context budgets and custom instructions](#context-budgets-and-custom-instructions).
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

The dashboard renders assistant Markdown with Streamdown and uses durable message IDs after acceptance. When an edit or regeneration is accepted, it keeps the visible messages shared with the new branch and shows the new reply as deltas arrive. It can start rendering without a second history request. After the run ends, it reloads the saved path with fresh version counts and pagination. It also reloads saved history after an early EOF or page refresh and polls while a saved run is active. Execution is request-scoped, so reopening a conversation reads committed output and status without reattaching to the original stream. [Run service](../../backend/src/services/chat_runs.py) · [Streaming service](../../backend/src/services/generation.py) · [Dashboard conversation](../../web/src/app/dashboard/conversation.tsx)

### Personal projects

A project is an independently owned `proj_` resource with a name and optional instructions. A chat has a nullable project reference. Existing chats stay in personal scope after migration `ee012be74ac4`. Membership changes leave the chat ID, message tree, runs, archive state and activity ordering intact. Deleting a project returns its conversations to personal scope and advances their revisions.

On the dashboard, open **Projects** in the sidebar to create a project, edit instructions or open its conversations. Use **Move to project** from an existing conversation’s action menu to assign it to a project or return it to the personal workspace.

| Endpoint | Behavior |
| --- | --- |
| `GET /api/v1/projects` | List your projects using `limit` and `cursor`. List items omit instruction text. |
| `POST /api/v1/projects` | Create with `name` and optional `instructions`. |
| `GET /api/v1/projects/{project_id}` | Read a project and its instructions. |
| `PATCH /api/v1/projects/{project_id}` | Update either field. Use null or blank instructions to clear them. |
| `DELETE /api/v1/projects/{project_id}` | Remove the project and keep its conversations. |
| `GET /api/v1/chats?project_id=…` | Filter owned chats to a project. Omitting the filter retains the account-wide list. |
| `POST /api/v1/chats` | Supply an optional `project_id` to create a chat in that project. |
| `PATCH /api/v1/chats/{chat_id}` | Supply `project_id` and the current `If-Match` revision to move a chat. Use `null` for personal scope. |

Project endpoints accept the same account credentials as chat, including PATs. Every assignment and read checks the authenticated resource owner. Other users’ projects return `404`. Project writes, moves and generation admission synchronize on the existing owner lock.

### Context budgets and custom instructions

**Settings → Model configurations → Custom instructions** applies to future dashboard and public API runs for the same account. The account settings API exposes `GET` and `PUT /api/v1/llm/instructions` to linked Keycloak users. Its JSON body and response are `{"instructions": "…"}`. Send `null` or blank text to clear the setting. Input is limited to 4,000 Unicode code points. PATs can submit chat runs using the saved instructions. Reading or editing the setting requires a Keycloak access token. Exact retries return the original run, and later edits and regenerations use the setting captured when their own run is admitted.

The engine estimates input as UTF-8 bytes plus 8 tokens per message and 16 per request. This estimate intentionally leaves room for text and framing and can underfill a model window. Model metadata can be fresh, stale, or unavailable. The default output reservation is up to 2,048 tokens and no more than a quarter of a known window, with a minimum of one token. A configured output cap takes precedence, bounded by the reported model maximum or a 4,096-token local ceiling if the maximum is unknown. The input budget is the window minus reserved output, bounded by the model input limit when advertised. With no known window, Xenon uses a local input ceiling of 32,768 estimated tokens, reduced by any advertised input limit. Aliases and uncatalogued model IDs use the limits available for that exact model ID.

A new run snapshots its project membership and project instructions at admission. The provider receives one system message with account defaults and project instructions, with project instructions given precedence where they conflict. Both contributions count toward the same input budget. A move or project settings change affects later runs, while an exact idempotent replay returns its original run. The selected model still comes from the account’s active configuration.

If the current request and instructions exceed the input budget, the accepted run saves a failed terminal event with `context_budget_exceeded` before calling the provider. OpenRouter sends saved instructions in a system message and forwards the effective output cap. Upstream rejections use the existing normalized error response. The mock simulates instruction usage and enforces the output cap without generating instruction-conditioned text.

Run diagnostics retain message IDs, budget values, estimate method, model-limit provenance, exclusion counts, project ID and instruction scope. Run records do not duplicate instruction text or transcripts. Instructions are stored on the account and covered by the existing database backup and deletion lifecycle. Migration `b1dc537c6ace` adds nullable columns without a backfill. Prior application versions can use the upgraded schema during an application rollback.

## Conversation search

Search covers titles and saved user and assistant message text across all branches of the caller’s chats. It searches active chats by default. **Include archived** expands the search and labels archived hits. Each hit has a plain-text snippet. A title hit opens the chat at its saved selection. The browser uses the same authenticated Next.js proxy as chat.

`GET /api/v1/chats/search` accepts `q`, `include_archived`, `limit`, and `cursor`. Results are ordered by relevance with a deterministic tie-breaker. Pass the response’s `next_cursor` as `cursor` with the same query and archive filter.

### Opening a match

`GET /api/v1/chats/{chat_id}/search-preview?message_id=…` opens a read-only preview around the matching message. Xenon uses the active path if it contains the match. Otherwise it prefers a saved continuation that contains the match and falls back to the newest descendant leaf. The dashboard scrolls to and focuses the match, including messages beyond the newest history page. Request older or newer pages through the same preview endpoint with the matching message ID and the corresponding cursor. Browsing preserves the saved selection and any active run.

**Continue on this branch** sends `match_id`, the preview’s `leaf_id`, and `expected_leaf_id` to `PUT /api/v1/chats/{chat_id}/search-preview`. Xenon verifies ownership and ancestry, checks for an active run, and records the branch change under the chat lock. A stale selection or a preview leaf that has gained new messages returns a conflict. Restore archived chats before composing.

### PostgreSQL query plan and resource limits

PostgreSQL uses GIN full-text indexes for titles and saved message text. The query applies ownership and archive filters before counting candidate hits. It reads at most 2,001 candidates to detect broad queries and ranks at most 2,000. It generates snippets only for the returned page. When a match is outside the active path, the preview resolves a valid saved continuation or fallback leaf in one query covering the matching subtree. [Search service](../../backend/src/services/chat_search.py) · [Search index migration](../../backend/alembic/versions/f8ce21aa93d0_chat_search.py)

| Limit | Current setting |
| --- | --- |
| Search input | Up to 200 characters and 12 terms |
| Search results | 20 by default, up to 25 per page |
| Preview messages | 25 by default, up to 50 per page |
| Snippets | Up to 320 characters |
| Concurrent search operations | Four per API process, shared by search, preview reads and pagination, and Continue |
| PostgreSQL transaction settings | 750 ms statement timeout, 150 ms lock timeout, and 2 MiB `work_mem` |

Queries with too many terms or matches return `422` and ask for a narrower query. Exhausted search capacity returns `429`. A PostgreSQL statement or lock timeout returns `503`. [Search budget configuration](../../backend/src/config/chat_search.py)

On a synthetic PostgreSQL dataset of 25,000 messages, selective searches used both GIN indexes. A broad query stopped at the 2,001-candidate probe and skipped ranking.

## Deployment and verification

The FastAPI startup command applies the Alembic migrations before serving traffic. The chat schema is additive. The retired snapshot-based `/api/v1/chat` endpoint stored its transcript in the browser page, so there is no database conversation data to backfill. Account deletion uses the same ownership cascade as hard chat deletion. Archive is reversible metadata. A recoverable trash or soft-delete workflow is deferred.

For local verification, set `MOCK_LLM_FIXTURE=mixed` in `backend/.env`, then start FastAPI and create and activate a Mock configuration in Settings. Create a chat, send a turn, reopen its saved URL, and continue the conversation. Use `MOCK_LLM_SCENARIO=slow_stream` to stop a reply after text arrives. Reload to verify the partial text is saved, then delete the chat and verify its URL no longer opens it. The default run deadline, checkpoint interval, and lease are 180, 2, and 30 seconds. The mock provider uses the same interface as future adapters. [Mock settings and scenarios](../../README.md#local-chat-generation)

For branch verification, regenerate an earlier reply, add a follow-up to one version, switch away, and switch back after reloading. Repeat with two continuations under one version and visit the older one last. Check that it reopens. Edit an earlier prompt with **Save and generate**, then switch back to the original path to verify that its follow-up turns were preserved.

The backend tests exercise real PostgreSQL constraints and run transitions when `XENON_CHAT_TEST_DSN` points to a disposable database. The full integration suite also verifies authentication, SSE through the Next.js proxy, Stop, PAT replay through Nginx, regeneration, editing, branch restoration, and hard deletion. [PostgreSQL chat tests](../../backend/tests/test_chat_postgres.py) · [End-to-end integration](../../tests/auth_integration.py)

Workspace ownership, multimodal parts, real providers, background execution, and resumable streams remain future work. The current implementation runs within Xenon’s modular monolith using FastAPI, Next.js, and PostgreSQL.
