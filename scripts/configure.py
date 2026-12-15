"""Render public deployment inputs. Actual secrets stay in the runtime environment."""

import json
import os
from pathlib import Path

import yaml


def render() -> None:
    """Map the canonical local configuration to Compose and Keycloak."""
    c = yaml.safe_load(Path("config.yaml").read_text())
    a = c["auth"]
    w = c["web"]["url"]
    g = c["gateway"]
    if c["production"]:
        raise ValueError(
            "Local Compose uses start-dev. Use TLS and hardened production services."
        )
    if not 0 < a["activity_seconds"] < a["idle_seconds"] <= a["absolute_seconds"]:
        raise ValueError("Invalid session limits")
    if not 0 < a["refresh_seconds"] < a["access_seconds"]:
        raise ValueError("Invalid token lifetimes")
    out = Path("tmp")
    for directory in ("nginx", "keycloak", "app", "tls"):
        (out / directory).mkdir(parents=True, exist_ok=True)
    container_api = "app" in os.getenv("COMPOSE_PROFILES", "").split(",")
    security = "tls.conf" if g["tls"] else "local.conf"
    nginx = Path("infra/nginx")
    template = (nginx / "nginx.conf.template").read_text()
    values = {
        "API_HOST": "api" if container_api else "host.docker.internal",
        "RESOLVE": "resolve" if container_api else "",
        "API_PORT": c["server"]["port"],
        "PORT": g["port"],
        "TLS": "ssl" if g["tls"] else "",
        "TIMEOUT": g["timeout_seconds"],
        "BODY": g["body_size"],
        "RATE": g["rate"],
        "BURST": g["burst"],
        "SECURITY": (nginx / security).read_text().strip(),
    }
    for name, value in values.items():
        template = template.replace("${" + name + "}", str(value))
    (out / "nginx/default.conf").write_text(template)
    realm = json.loads(Path("infra/keycloak/xenon-realm.json").read_text())
    realm.update(
        realm=a["realm"],
        accessTokenLifespan=a["access_seconds"],
        ssoSessionIdleTimeout=a["idle_seconds"],
        ssoSessionMaxLifespan=a["absolute_seconds"],
        revokeRefreshToken=True,
        refreshTokenMaxReuse=0,
        bruteForceProtected=True,
    )
    web = realm["clients"][0]
    web.update(
        clientId=a["web_client"],
        rootUrl=w,
        baseUrl=w + "/",
        webOrigins=[w],
        redirectUris=[
            w + "/api/auth/callback/" + p for p in ("keycloak", "keycloak-registration")
        ],
    )
    web["attributes"]["post.logout.redirect.uris"] = w + "/##" + w + "/login?expired=1"
    web["protocolMappers"][0]["config"]["included.custom.audience"] = a["audience"]
    management = a["management_client"]
    realm["clients"].append(
        {
            "clientId": management,
            "serviceAccountsEnabled": True,
            "standardFlowEnabled": False,
            "directAccessGrantsEnabled": False,
            "publicClient": False,
            "secret": "${KEYCLOAK_MANAGEMENT_CLIENT_SECRET}",
            "protocol": "openid-connect",
        }
    )
    realm["users"] = [
        {
            "username": "service-account-" + management,
            "enabled": True,
            "serviceAccountClientId": management,
            "clientRoles": {"realm-management": ["manage-users"]},
        }
    ]
    if a["enable_test_client"]:
        realm["clients"].append(
            {
                "clientId": a["test_client"],
                "enabled": True,
                "publicClient": True,
                "standardFlowEnabled": False,
                "directAccessGrantsEnabled": False,
                "protocol": "openid-connect",
                "attributes": {"oauth2.device.authorization.grant.enabled": "true"},
                "defaultClientScopes": ["basic", "profile", "email"],
                "protocolMappers": web["protocolMappers"],
            }
        )
    # Containers resolve services through Compose DNS. Keep the browser issuer unchanged.
    c["server"]["host"] = "0.0.0.0"
    c["database"].update(host="db", port=5432)
    c["web"]["backend_url"] = f"http://api:{c['server']['port']}"
    a["internal_url"] = "http://keycloak:8080"
    a["jwks_url"] = (
        f"{a['internal_url']}/realms/{a['realm']}/protocol/openid-connect/certs"
    )
    (out / "app/docker.yaml").write_text(yaml.safe_dump(c))
    (out / "keycloak/xenon-realm.json").write_text(json.dumps(realm, indent=2))


if __name__ == "__main__":
    render()
