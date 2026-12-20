# Xenon

## Local development

Follow [How to run Xenon](How-To-Run.md) for first-time environment setup and startup instructions.

From the repository root, start external services with `docker compose --env-file infra/.env up -d db keycloak nginx`. Run `uv run main.py` in `backend/` and `npm run dev` in `web/` in separate terminals.

For a fully containerised stack, stop the local processes and run `COMPOSE_PROFILES=app docker compose --env-file infra/.env up -d --build`. Stop it with `COMPOSE_PROFILES=app docker compose --env-file infra/.env down`. The profile tells Nginx to use the private API container. Use `docker compose --env-file infra/.env down` before switching from local to containerised mode so Nginx reloads its upstream.

### Existing installations

Back up both databases and preserve credentials before upgrading. PostgreSQL only runs its bootstrap SQL for new volumes. For an existing installation, keep the existing database name in YAML, provision the roles in [the bootstrap SQL](infra/postgres/init-keycloak.sql) manually and transfer ownership of existing Xenon objects to xenon_api and Keycloak objects to xenon_idp. Ensure xenon_web exists before Alembic runs. Do not re-run CREATE DATABASE on populated databases. Validate on a restored copy first.

The backend runs Alembic before serving traffic. Keycloak skips importing an existing realm. The checked-in realm supplies initial defaults. After changing client settings or the token and session lifetimes in `config.yaml`, run `docker compose --env-file infra/.env up -d` and then `uv run --no-project --with pyyaml --with httpx --with python-dotenv scripts/reconcile.py` with valid local administrator credentials. This updates managed client configuration, roles and session lifetimes while preserving identities. Restart affected services after changing mounted configuration. Review existing administrator assignments. Existing realms are not replaced: if the old `xenon-api-test` client exists, disable or remove it in the Keycloak admin console; it is no longer accepted by the backend.

### Direct API access

Create a personal access token in the web dashboard to call the public API. Treat the token as a secret and revoke it when no longer needed.

### Verification

Run `uv run python -m unittest discover -s tests` in backend with the PostgreSQL build dependencies installed. Run `npm ci`, `npm run typecheck`, `npm run lint`, `npm run format:check` and `npm run build` in web. The [integration workflow](.github/workflows/backend.yml) uses an isolated Compose project, creates disposable users and deletes them. Stop competing localhost services before running it.

To measure application coverage, run `uv run coverage run -m unittest discover -s tests`
followed by `uv run coverage report` in `backend/`. In `web/`, run
`npm run test:coverage`. CI passes the backend XML and web LCOV reports to
the corresponding SonarQube Cloud jobs. Local coverage covers the full
application scope, while SonarQube applies its quality gate to new code.

See [authentication architecture](docs/Engineering/High-Level-Architecture.md) for deployment boundaries and operational recovery.

For local API TLS, mount your trusted localhost certificate chain and private key as `tmp/tls/fullchain.pem` and `tmp/tls/privkey.pem`, restrict key permissions, run `GATEWAY_MODE=tls docker compose --env-file infra/.env up -d nginx`. Keep GATEWAY_MODE set for subsequent Compose commands. Use HTTPS for gateway requests in that configuration.

### Local chat generation

Set `LLM_PROVIDER=mock` in `backend/.env` and restart the API. With Docker
Compose, recreate the API container so it picks up the changed environment.
Sign in, send a message from the dashboard, and watch the response appear in
chunks. Click **Stop** during a response to cancel it and keep the text already
received. Chats and messages are saved in PostgreSQL, so you can reopen and
continue a conversation. The test command also runs migration and chat integration
tests when `XENON_CHAT_TEST_DSN` points to a disposable PostgreSQL 17 database
with the `xenon_web` role created.

| Backend setting | Default | Effect |
| --- | --- | --- |
| `LLM_PROVIDER` | `disabled` | Select `mock` to enable local generation. |
| `LLM_GENERATION_TIMEOUT_SECONDS` | `180` | Limit the request-scoped generation time. |
| `LLM_CHECKPOINT_SECONDS` | `2` | Save partial output and check for stop requests at this interval. |
| `LLM_RUN_LEASE_SECONDS` | `30` | Allow recovery after a run stops renewing its database lease. |
| `MOCK_LLM_FIXTURE` | `default` | Choose `default`, `short`, `technical`, or `mixed`. |
| `MOCK_LLM_SCENARIO` | `success` | Choose one of the scenarios below. |
| `MOCK_LLM_TTFT_MS` | `300` | Delay before the first text chunk. |
| `MOCK_LLM_CHUNK_DELAY_MS` | `25` | Delay between chunks. |
| `MOCK_LLM_CHUNK_SIZE` | `8` | Unicode code points per chunk. |
| `MOCK_LLM_JITTER_MS` | `0` | Maximum seeded variation in each inter-chunk delay. |
| `MOCK_LLM_SEED` | `42` | Seed used independently for each request. |
| `MOCK_LLM_RESPONSE_CHARS` | unset | Exact text length for a successful response. Repeats or clips the fixture as needed. |

The default fixture gives a conversational reply to any prompt. Set
`MOCK_LLM_FIXTURE=mixed` to verify that assistant replies render Markdown as they
stream, including highlighted code, tables, inline and display math, and Unicode.

Use `slow_start` or `slow_stream` to multiply the corresponding delay by five.
Choose `empty` or `truncated` for successful edge cases. `error_before` and `rate_limit` fail after the run is accepted, while
`error_midstream` fails after partial text. `timeout` emits a timeout problem after the
configured first-chunk delay. For cancellation, use `slow_stream` with the
`technical` fixture and click **Stop**. Set both delays and jitter to zero to
exercise the provider without wait time.

Authenticated clients create or list conversations at `/api/v1/chats`.
Submit a turn to `POST /api/v1/chats/{chat_id}/runs` with an `Idempotency-Key`,
the current `expected_leaf_id` (null for an empty chat), and
`"content": [{"type": "text", "text": "Hello"}]`. A new run streams SSE
`accepted`, `delta`, and `terminal` events. An exact retry returns the saved
run as JSON. Retrieve the saved path at `/api/v1/chats/{chat_id}/messages`.
See the [core chat workflow](docs/Engineering/Core-Chat-Workflow.md) for
cancellation, recovery, and deletion behavior.

To add a real provider, implement the normalized generation contract in
`backend/src/llm/provider.py` and register its configuration and selection in the
backend. Provider changes take effect on API restart. The mock is blocked in
production, and generation errors never fall back to another provider.
