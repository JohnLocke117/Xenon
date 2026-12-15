# Run Xenon locally

Use Docker Desktop with a current Docker Compose v2 or newer, uv, and Node.js 22.18+ with npm. Start Docker Desktop first. Run each command block from the repository root in a fresh terminal.

## First-time setup

From the repository root, copy the [environment template](.env.example) and install the UI dependencies. The `-n` flag preserves an existing `.env`.

```sh
cp -n .env.example .env
(cd web && npm ci)
```

Fill each blank in the root `.env` once. For a fresh install, run `openssl rand -hex 32` independently for each blank. Keep the file private and out of Git.

Compose passes each container only the variables listed for that service. The local API and UI read the root file directly. Nginx needs no credentials. Non-secret application settings live in [config.yaml](config.yaml).

**Existing installations** should copy existing values into the root file before retiring older service files. Preserve the database passwords, Keycloak client secrets and session encryption key. Remove stale shell exports and old Next.js environment overrides after migration. Restart affected processes after changes. See [existing installations](README.md#existing-installations) for database and Keycloak updates.

## Daily startup

### 1. External services

```sh
docker compose up -d db keycloak nginx
```

All five services are defined in [docker-compose.yaml](docker-compose.yaml). This command starts only PostgreSQL, Keycloak and Nginx. Plain `docker compose up -d` starts the same three services by default. Wait for PostgreSQL to report healthy in `docker compose ps` before starting the backend. The API and UI run locally.

Keycloak imports the [realm definition](infra/keycloak/xenon-realm.json) on first startup. Nginx reads its [gateway configuration](infra/nginx/api.conf) directly. There is no configuration generation step. For changes to an existing realm, see [existing installations](README.md#existing-installations).

### 2. Backend terminal

```sh
cd backend
uv run main.py
```

uv installs the project dependencies as needed. The entry point applies Alembic migrations before serving FastAPI on `127.0.0.1:8000`. FastAPI starts the account deletion retry worker.

### 3. UI terminal

```sh
cd web
npm run dev
```

Next.js starts the session expiry worker. Open [Xenon](http://localhost:3000). Keycloak may take a little longer to start on the first run. Wait until [realm discovery](http://localhost:8081/realms/xenon/.well-known/openid-configuration) returns JSON before signing in.

| Service | Local address |
| --- | --- |
| Xenon UI | http://localhost:3000 |
| Direct API through Nginx | http://localhost:8080/api/v1 |
| FastAPI for the BFF | http://127.0.0.1:8000 |
| Keycloak | http://localhost:8081 |
| PostgreSQL | 127.0.0.1 on port 5432 |

Nginx reaches the host API through Docker Desktop's `host.docker.internal`. A 503 is expected until the backend starts. Requests without a valid access token receive 401.

## Stop

Press Ctrl+C in the UI and backend terminals. From the repository root, stop the external services and retain database data.

```sh
docker compose down
```

For startup issues, inspect `docker compose ps -a` and `docker compose logs --tail 50 db keycloak nginx`. If npm is unavailable, install Node.js with npm and reopen the terminal.
