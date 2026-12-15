# Run Xenon locally

Use Docker Desktop with a current Docker Compose v2 or newer, uv, and Node.js 22.18+ with npm. Start Docker Desktop first. Run each command block from the repository root in a fresh terminal.

## First-time setup

Copy the three environment templates once. The `-n` flag preserves existing files.

```sh
cp -n backend/.env.example backend/.env
cp -n web/.env.example web/.env
cp -n infra/.env.example infra/.env
(cd web && npm ci)
```

Fill every blank value before starting Docker. Run `openssl rand -hex 32` once for each new secret. **Use the same BFF_SERVICE_TOKEN in backend/.env and web/.env.** Keep all other secrets independent. Keep the default database username and UI URL.

- `backend/.env` supplies the API database credentials and Keycloak management secret.
- `web/.env` supplies the Auth.js secrets, session database password and encryption key.
- `infra/.env` supplies the PostgreSQL bootstrap password and Keycloak database and administrator credentials.

Compose reads all three files. No root `.env` is required. Keep the session encryption key stable across restarts. See [existing installations](README.md#existing-installations) before changing credentials for an existing database.

## Daily startup

### 1. External services

```sh
docker compose up -d
```

This starts PostgreSQL, Keycloak and Nginx. A one-time setup container renders configuration under `tmp/` and exits. An exit code of zero for `setup` is expected. The default configuration leaves the API and UI on your machine.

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

For startup issues, inspect `docker compose ps -a` and `docker compose logs --tail 50 setup db keycloak nginx`. If npm is unavailable, install Node.js with npm and reopen the terminal.
