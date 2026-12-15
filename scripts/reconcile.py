"""Update managed clients and realm settings without replacing users or realm keys."""

import json
from pathlib import Path
from urllib.parse import urlsplit

import httpx
import yaml


def reconcile() -> None:
    """Apply the rendered local realm to an existing development installation."""
    cfg = yaml.safe_load(Path("config.yaml").read_text())
    issuer = urlsplit(cfg["auth"]["issuer"])
    if cfg["production"] or issuer.hostname != "localhost":
        raise ValueError("Local development only")
    env = dict(
        line.split("=", 1)
        for service in ("infra", "backend", "web")
        for line in Path(service, ".env").read_text().splitlines()
        if line and not line.startswith("#") and "=" in line
    )
    realm = json.loads(Path("tmp/keycloak/xenon-realm.json").read_text())
    with httpx.Client(base_url=f"http://{issuer.netloc}", trust_env=False) as client:
        auth = client.post(
            "/realms/master/protocol/openid-connect/token",
            data={
                "client_id": "admin-cli",
                "grant_type": "password",
                "username": env["KC_BOOTSTRAP_ADMIN_USERNAME"],
                "password": env["KC_BOOTSTRAP_ADMIN_PASSWORD"],
            },
        )
        client.headers["Authorization"] = (
            "Bearer " + auth.raise_for_status().json()["access_token"]
        )
        root = "/admin/realms/" + realm["realm"]

        def get(path: str) -> dict:
            """Read one Keycloak resource."""
            return client.get(root + path).raise_for_status().json()

        def lookup(name: str) -> dict | None:
            """Resolve an exact client name."""
            return next(
                (c for c in get("/clients?clientId=" + name) if c["clientId"] == name),
                None,
            )

        client.put(
            root,
            json={
                k: realm[k]
                for k in (
                    "accessTokenLifespan",
                    "ssoSessionIdleTimeout",
                    "ssoSessionMaxLifespan",
                    "revokeRefreshToken",
                    "refreshTokenMaxReuse",
                    "bruteForceProtected",
                )
            },
        ).raise_for_status()
        scopes = {s["name"]: s["id"] for s in get("/client-scopes")}
        for spec in realm["clients"]:
            name = spec["clientId"]
            if "secret" in spec:
                spec["secret"] = env[spec["secret"][2:-1]]
            existing = lookup(name)
            if existing:
                client.put(
                    root + "/clients/" + existing["id"], json=spec
                ).raise_for_status()
            else:
                client.post(root + "/clients", json=spec).raise_for_status()
            path = "/clients/" + lookup(name)["id"]
            for scope in spec.get("defaultClientScopes", []):
                client.put(
                    root + path + "/default-client-scopes/" + scopes[scope]
                ).raise_for_status()
            if spec.get("serviceAccountsEnabled"):
                account = get(path + "/service-account-user")
                management = lookup("realm-management")["id"]
                role = get("/clients/" + management + "/roles/manage-users")
                client.post(
                    root
                    + "/users/"
                    + account["id"]
                    + "/role-mappings/clients/"
                    + management,
                    json=[role],
                ).raise_for_status()
        test = lookup(cfg["auth"]["test_client"])
        if test and not cfg["auth"]["enable_test_client"]:
            client.put(
                root + "/clients/" + test["id"], json={"enabled": False}
            ).raise_for_status()


if __name__ == "__main__":
    reconcile()
