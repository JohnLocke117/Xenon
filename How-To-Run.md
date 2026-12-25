# Run Xenon locally

Use Docker Desktop with a current Docker Compose v2 or newer, uv, and Node.js 22.18+ with npm. Start Docker Desktop first. Run each command block from the repository root in a fresh terminal.

## First-time setup

From the repository root, copy the environment templates and install the UI dependencies. The `-n` flag preserves existing files.

```sh
cp -n infra/.env.example infra/.env
cp -n backend/.env.example backend/.env
cp -n web/.env.example web/.env.local
(cd web && npm ci)
```

Fill the blanks with independent values from `openssl rand -hex 32`, except that `BFF_SERVICE_TOKEN` must have the **same** value in `backend/.env` and `web/.env.local`. Keep all three files private and out of Git. `infra/.env` owns infrastructure credentials, including the database and Keycloak client secrets shared with applications. The applications read only their required settings; each service file contains its own application secrets. Process environment variables override file values. Next.js also loads its own environment files, so remove stale overrides when migrating.

To save OpenRouter configurations, set `LLM_CREDENTIAL_KEY` in `backend/.env` before starting the backend. For a new installation, generate this key with `openssl rand -base64 32`. Keep the same key and version for existing saved credentials. Restart the local backend after changing its environment, or recreate the backend container if using the Compose app profile. **Test connection** can succeed before credential storage is configured because it only checks the OpenRouter key.

**Existing installations:** Copy each value from the old root `.env` to its corresponding new file. In particular, preserve all database passwords, Keycloak client secrets, `AUTH_SECRET`, `SESSION_ENCRYPTION_KEY`, and the shared BFF token. Keep the old root file until migration is verified, then remove it securely. Do not generate replacements for existing credentials without coordinating the affected systems. PostgreSQL bootstrap credentials do not change existing database roles. See [existing installations](README.md#existing-installations).

Compose commands must use `--env-file infra/.env`: this selects the file used to interpolate infrastructure credentials. The app profile also reads `backend/.env` and `web/.env.local` into their respective containers. Do not put infrastructure credentials in the application files.

## Daily startup

### 1. External services

```sh
docker compose --env-file infra/.env up -d db keycloak nginx
```

All five services are defined in [docker-compose.yaml](docker-compose.yaml). This command starts only PostgreSQL, Keycloak and Nginx. Plain `docker compose --env-file infra/.env up -d` starts the same three services by default. Wait for PostgreSQL to report healthy in `docker compose --env-file infra/.env ps` before starting the backend. The API and UI run locally.

Keycloak imports the [realm definition](infra/keycloak/xenon-realm.json) on first startup. Nginx reads its [gateway configuration](infra/nginx/api.conf) directly. There is no configuration generation step. For changes to an existing realm, see [existing installations](README.md#existing-installations).

Compose mounts the Xenon login theme into Keycloak. If the realm already exists, start the updated container and set **Login theme** to **xenon** under **Realm settings → Themes** for the Xenon realm. The existing [realm reconciliation command](README.md#existing-installations) also applies this setting and updates the managed client configuration.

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

Next.js starts the session expiry worker. Open [Xenon](http://localhost:3000) to see the Xenon sign-in page. **Continue with Keycloak** opens the login form. Select **Sign up** on that form to start registration. Keycloak may take a little longer to start on the first run. Wait until [realm discovery](http://localhost:8081/realms/xenon/.well-known/openid-configuration) returns JSON before signing in.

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
docker compose --env-file infra/.env down
```

For startup issues, inspect `docker compose --env-file infra/.env ps -a` and `docker compose --env-file infra/.env logs --tail 50 db keycloak nginx`. If npm is unavailable, install Node.js with npm and reopen the terminal.
