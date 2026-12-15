# Xenon

## Local development

Follow [How to run Xenon](How-To-Run.md) for first-time environment setup and startup instructions.

From the repository root, start external services with `docker compose up -d db keycloak nginx`. Run `uv run main.py` in `backend/` and `npm run dev` in `web/` in separate terminals.

For a fully containerised stack, stop the local processes and run `COMPOSE_PROFILES=app docker compose up -d --build`. Stop it with `COMPOSE_PROFILES=app docker compose down`. The profile tells Nginx to use the private API container. Use `docker compose down` before switching from local to containerised mode so Nginx reloads its upstream.

### Existing installations

Back up both databases and preserve credentials before upgrading. PostgreSQL only runs its bootstrap SQL for new volumes. For an existing installation, keep the existing database name in YAML, provision the roles in [the bootstrap SQL](infra/postgres/init-keycloak.sql) manually and transfer ownership of existing Xenon objects to xenon_api and Keycloak objects to xenon_idp. Ensure xenon_web exists before Alembic runs. Do not re-run CREATE DATABASE on populated databases. Validate on a restored copy first.

The backend runs Alembic before serving traffic. Keycloak skips importing an existing realm. The checked-in realm supplies initial defaults. After changing client settings or the token and session lifetimes in `config.yaml`, run `docker compose up -d` and then `uv run --no-project --with pyyaml --with httpx --with python-dotenv scripts/reconcile.py` with valid local administrator credentials. This updates managed client configuration, roles and session lifetimes while preserving identities. Restart affected services after changing mounted configuration. Review existing administrator assignments.

### Direct API testing

Set `auth.enable_test_client` to true, run `docker compose up -d`, restart the backend and reconcile the realm. Register the configured disposable `auth.test_email` through the UI as a basic user. Use the following commands and complete the device prompt in a browser signed in as that user.

```sh
TOKEN=$(scripts/get-test-token)
curl -H "Authorization: Bearer $TOKEN" http://localhost:8080/api/v1/users/me
unset TOKEN
```

The utility returns one short-lived JWT. Never paste it into logs or commit it. Disable the client and reconcile again after testing. DELETE on this endpoint permanently removes both accounts. PAT support is deferred.

### Verification

Run `uv run python -m unittest discover -s tests` in backend with the PostgreSQL build dependencies installed. Run `npm ci`, `npm run typecheck`, `npm run lint`, `npm run format:check` and `npm run build` in web. The [integration workflow](.github/workflows/auth.yml) uses an isolated Compose project, creates disposable users and deletes them. Stop competing localhost services before running it.

See [authentication architecture](docs/Engineering/High-Level-Architecture.md) for deployment boundaries and operational recovery.

For local API TLS, mount your trusted localhost certificate chain and private key as `tmp/tls/fullchain.pem` and `tmp/tls/privkey.pem`, restrict key permissions, set `gateway.tls` to true for the device utility and run `GATEWAY_MODE=tls docker compose up -d nginx`. Keep GATEWAY_MODE set for subsequent Compose commands. Use HTTPS for gateway requests in that configuration.
