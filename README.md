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
