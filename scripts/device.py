"""Issue a single test access token through the local Keycloak device flow."""

import sys
import time
from pathlib import Path

import httpx
import yaml


def issue() -> None:
    """Keep user codes on the terminal and write only the JWT to the caller."""
    cfg = yaml.safe_load(Path("config.yaml").read_text())
    a = cfg["auth"]
    if cfg["production"] or not a["enable_test_client"]:
        sys.exit("Enable auth.enable_test_client and reconcile the local realm first")
    scheme = "https" if cfg["gateway"]["tls"] else "http"
    url = a["issuer"] + "/protocol/openid-connect"
    with httpx.Client(trust_env=False) as client:
        auth = (
            client.post(
                url + "/auth/device",
                data={"client_id": a["test_client"], "scope": "openid profile email"},
            )
            .raise_for_status()
            .json()
        )
        sys.stderr.write(
            f"Sign in as {a['test_email']} at {auth['verification_uri']} using {auth['user_code']}\n"
        )
        interval = auth.get("interval", 5)
        deadline = time.monotonic() + auth["expires_in"]
        while time.monotonic() < deadline:
            time.sleep(interval)
            result = client.post(
                url + "/token",
                data={
                    "client_id": a["test_client"],
                    "device_code": auth["device_code"],
                    "grant_type": "urn:ietf:params:oauth:grant-type:device_code",
                },
            ).json()
            if result.get("error") == "slow_down":
                interval += 5
            elif "access_token" in result:
                token = result["access_token"]
                profile = (
                    client.get(
                        f"{scheme}://localhost:{cfg['gateway']['port']}/api/v1/users/me",
                        headers={"Authorization": "Bearer " + token},
                    )
                    .raise_for_status()
                    .json()
                )
                if profile["email"] != a["test_email"] or profile["role"] != "basic":
                    sys.exit("Unexpected test identity")
                sys.stdout.write(token + "\n")
                return
            elif result.get("error") != "authorization_pending":
                sys.exit("Device authorization failed")
    sys.exit("Device code expired")


if __name__ == "__main__":
    issue()
