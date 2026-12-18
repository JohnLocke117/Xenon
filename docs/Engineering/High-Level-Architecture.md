# Authentication architecture

```mermaid
sequenceDiagram
    Browser->>Auth.js: Sign in
    Auth.js->>Keycloak: OIDC code exchange with PKCE
    Auth.js->>FastAPI: POST /auth/provision with JWT and service credential
    FastAPI->>PostgreSQL: Resolve verified subject
    Auth.js->>PostgreSQL: Store encrypted credentials
    Auth.js-->>Browser: HTTP-only session cookie
    Browser->>Auth.js: Dashboard
    Auth.js->>FastAPI: GET /api/v1/users/me with JWT
    APIClient->>Nginx: Bearer access JWT
    Nginx->>FastAPI: Forward /api/v1/ and JWT
    FastAPI->>Keycloak: Retrieve signing keys on cache miss
    FastAPI->>PostgreSQL: Resolve Principal and deletion state
```

FastAPI validates the signature, exact issuer, API audience, token lifetime, access token type and approved client. The Keycloak subject selects the local account. PostgreSQL determines privileges. Provisioning requires the web client and service credential and only grants bootstrap admin to verified configured addresses.

The BFF stores encrypted tokens in a restricted schema. User interaction updates a server-side idle deadline. An immutable deadline caps the session even if Auth.js renews its cookie. Row locks serialise refresh. Expiry and logout revoke local access and schedule Keycloak logout. Existing access JWTs may remain independently valid until expiry. Monitor expiry worker failures and repeated logout retries.

All REST routes require a bearer credential including health and readiness. GET returns the caller's profile. PATCH accepts only a nonempty display name up to 255 characters. DELETE accepts any valid caller token and permanently deletes the caller in both systems. A 204 confirms completion. A 202 means access is revoked and remote deletion is queued. The worker retries with exponential backoff. Investigate rows in account_deletion at the configured retry limit, restore management permissions or connectivity, then reset attempts and next_attempt_at for the affected job to resume. Never clear pending jobs to bypass revocation.

## Deployment boundaries

The supplied Compose stack is for local development. For production, use separate HTTPS origins for UI, API and Keycloak, private TLS service connections, production Keycloak with email verification and SMTP, and isolate the admin endpoint. Set production to true and remove any obsolete development test client from existing Keycloak realms. Allow only Nginx and the BFF to reach FastAPI. Restrict the realm management credential to backend services. The built-in manage-users permission is realm-wide. Use a dedicated Xenon realm. Public traffic must never reach PostgreSQL or internal provisioning.

Use the gateway template with a TLS listener and certificate mounts or a trusted TLS terminator. Restrict incoming Host values to deployment origins. Enforce header and connection limits at the edge and keep credentials, cookies and callback queries out of logs. Set the public issuer to exactly match the issued tokens. The trusted JWKS URL may use private DNS.
