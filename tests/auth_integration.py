"""Exercise disposable local OIDC, gateway and account deletion without logging tokens."""

import base64
import hashlib
import html
import json
import re
import secrets
import subprocess
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlsplit
from uuid import UUID

import httpx
import yaml
from dotenv import dotenv_values


def verify_projects(
    client: httpx.Client, ui: str, gateway: str, pat: dict[str, str]
) -> None:
    """Exercise project settings and the shared admission path through both gateways."""
    dashboard = ui + "/api/projects"
    chat_proxy = ui + "/api/chats"
    public = gateway + "/api/v1/projects"
    chat_api = gateway + "/api/v1/chats"
    origin = {"Origin": ui}
    assert (
        "Create project"
        in client.get(ui + "/dashboard/projects").raise_for_status().text
    )
    assert client.post(dashboard, json={"name": "Cross-origin"}).status_code == 403

    created = client.post(
        dashboard,
        headers=origin,
        json={"name": "Research", "instructions": "Use examples."},
    ).raise_for_status()
    project_id = created.json()["id"]
    assert created.headers["location"] == f"/api/projects/{project_id}"
    assert client.get(public, headers=pat).raise_for_status().json()["items"] == [
        {"id": project_id, "name": "Research"}
    ]
    instructions = "Use two short examples."
    updated = (
        client.patch(
            f"{public}/{project_id}",
            headers=pat,
            json={"name": "Research project", "instructions": instructions},
        )
        .raise_for_status()
        .json()
    )
    assert client.get(f"{dashboard}/{project_id}").raise_for_status().json() == updated

    chat = client.post(
        chat_api, headers=pat, json={"title": "Project conversation"}
    ).raise_for_status()
    chat_id = chat.json()["id"]
    body = {"expected_leaf_id": None, "content": [{"type": "text", "text": "Hello"}]}
    moved = client.patch(
        f"{chat_proxy}/{chat_id}",
        headers=origin | {"If-Match": chat.headers["etag"]},
        json={"project_id": project_id},
    ).raise_for_status()
    assert moved.json()["project_id"] == project_id
    new_chat = (
        client.post(chat_proxy, headers=origin, json={"project_id": project_id})
        .raise_for_status()
        .json()
    )
    assert new_chat["project_id"] == project_id
    scoped = (
        client.get(chat_proxy, params={"project_id": project_id})
        .raise_for_status()
        .json()
    )
    assert {item["id"] for item in scoped["items"]} == {chat_id, new_chat["id"]}

    for path, auth in (
        (f"{chat_api}/{chat_id}/runs", pat),
        (f"{chat_proxy}/{new_chat['id']}/runs", origin),
    ):
        reply = client.post(
            path, headers=auth | {"Idempotency-Key": "project-instructions"}, json=body
        ).raise_for_status()
        lines = reply.text.splitlines()
        run = json.loads(
            lines[lines.index("event: terminal") + 1].removeprefix("data: ")
        )
        assert run["status"] == "completed"
        assert run["input_tokens"] == 2 + (len(instructions) + 3) // 4
        assert instructions not in reply.text

    prior = client.get(f"{chat_api}/{chat_id}", headers=pat).raise_for_status()
    moved_out = (
        client.patch(
            f"{chat_api}/{chat_id}",
            headers=pat | {"If-Match": prior.headers["etag"]},
            json={"project_id": None},
        )
        .raise_for_status()
        .json()
    )
    assert moved_out["project_id"] is None
    assert moved_out["leaf_id"] == prior.json()["leaf_id"]
    assert client.delete(f"{dashboard}/{project_id}", headers=origin).status_code == 204
    retained = (
        client.get(f"{chat_api}/{new_chat['id']}", headers=pat)
        .raise_for_status()
        .json()
    )
    assert retained["project_id"] is None and retained["leaf_id"] is not None


def verify(expire: str) -> None:
    """Create a unique fixture in the isolated test stack and delete only that fixture."""
    cfg = yaml.safe_load(Path("config.yaml").read_text())
    a = cfg["auth"]
    issuer = a["issuer"]
    ui = cfg["web"]["url"]
    issuer_url = urlsplit(issuer)
    ui_url = urlsplit(ui)
    assert (issuer_url.scheme, issuer_url.hostname, issuer_url.path) == (
        "http",
        "localhost",
        "/realms/xenon",
    )
    assert (ui_url.scheme, ui_url.hostname, ui_url.path) == ("http", "localhost", "")
    env = dotenv_values("infra/.env")
    kc = issuer + "/protocol/openid-connect"
    gateway = "http://localhost:" + str(cfg["gateway"]["port"])
    api = gateway + "/api/v1/users/me"
    client = httpx.Client(timeout=15, trust_env=False)
    assert client.get(api).status_code == 401
    assert client.get(gateway + "/auth/provision").status_code == 404
    assert client.get(gateway + "/auth/pats").status_code == 404
    assert client.get(ui + "/api/pats").status_code == 401
    assert client.get(ui + "/api/llm/instructions").status_code == 401
    rejected = client.get(
        gateway + "/api/v1/health", headers={"Authorization": "Bearer abc.def.ghi"}
    )
    assert rejected.status_code == 401, (
        f"Gateway should reject the malformed bearer token, got HTTP {rejected.status_code}"
    )
    admin = client.post(
        kc + "/token",
        data={
            "client_id": a["management_client"],
            "client_secret": env["KEYCLOAK_MANAGEMENT_CLIENT_SECRET"],
            "grant_type": "client_credentials",
        },
    ).json()["access_token"]
    authorization = {"Authorization": "Bearer " + admin}
    email = secrets.token_hex(10) + "@example.invalid"
    password = secrets.token_urlsafe(32)
    users = f"http://{issuer_url.netloc}/admin/realms/xenon/users"
    new = client.post(
        users,
        headers=authorization,
        json={
            "username": email,
            "email": email,
            "enabled": True,
            "firstName": "Fixture",
            "emailVerified": True,
            "credentials": [
                {"type": "password", "temporary": False, "value": password}
            ],
        },
    )
    assert new.status_code == 201, new.status_code
    subject = new.headers["location"].split("/")[-1]

    def open_keycloak(browser: httpx.Client, landing_path: str) -> httpx.Response:
        landing = browser.get(ui + landing_path, follow_redirects=True)
        assert landing.status_code == 200
        assert landing.url.port == ui_url.port
        assert "Continue with Keycloak" in landing.text
        assert "Sign up" not in landing.text
        assert 'type="password"' not in landing.text
        form = re.search(
            r'<form[^>]*id="keycloak-entry"[^>]*>(.*?)</form>', landing.text
        )
        assert form is not None
        action = re.search(r'name="(\$ACTION_ID_[^"]+)"', form[1])
        assert action is not None
        assert 'name="intent" value="login"' in form[1]
        return browser.post(
            landing.url,
            files={action[1]: (None, ""), "intent": (None, "login")},
            headers={"Origin": ui},
            follow_redirects=True,
        )

    try:
        with httpx.Client(timeout=15, trust_env=False) as registration:
            login = open_keycloak(registration, "/signup")
            assert 'id="kc-form-login"' in login.text
            switch_link = re.search(
                r'id="kc-registration".*?<a href="([^"]+)"', login.text, re.DOTALL
            )
            assert switch_link is not None
            for cookie in registration.cookies.jar:
                cookie.secure = False
            signup = registration.get(
                urljoin(str(login.url), html.unescape(switch_link[1])),
                follow_redirects=True,
            )
            assert signup.status_code == 200
            assert 'id="kc-register-form"' in signup.text
            assert "/xenon/auth.css" in signup.text

        assert client.get(ui + "/").status_code == 200
        page = open_keycloak(client, "/")
        assert page.url.host == "localhost" and page.url.port == issuer_url.port, (
            page.url.path
        )
        assert 'id="kc-form-login"' in page.text
        assert "/xenon/auth.css" in page.text
        action = html.unescape(re.search(r'<form[^>]*action="([^"]+)"', page.text)[1])
        assert action.startswith(issuer + "/")
        # Simulate browser secure-cookie handling for localhost only.
        for cookie in client.cookies.jar:
            cookie.secure = False
        result = client.post(
            action,
            data={"username": email, "password": password},
            follow_redirects=True,
        )
        for cookie in client.cookies.jar:
            cookie.secure = False
        verifier = secrets.token_urlsafe(48)
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .decode()
            .rstrip("=")
        )
        redirect = ui + "/api/auth/callback/keycloak"
        code = client.get(
            kc + "/auth",
            params={
                "client_id": a["web_client"],
                "redirect_uri": redirect,
                "response_type": "code",
                "scope": "openid profile email",
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            },
        )
        tokens = client.post(
            kc + "/token",
            data={
                "client_id": a["web_client"],
                "client_secret": env["AUTH_KEYCLOAK_SECRET"],
                "redirect_uri": redirect,
                "grant_type": "authorization_code",
                "code_verifier": verifier,
                "code": parse_qs(urlsplit(code.headers["location"]).query)["code"][0],
            },
        ).json()
        assert result.status_code == 200 and result.url.path == "/dashboard"
        assert "Message Xenon" in result.text
        assert email in client.get(ui + "/dashboard/settings").text
        assert client.get(ui + "/api/session").status_code == 200
        assert client.post(ui + "/api/session").status_code == 403
        assert (
            client.post(
                ui + "/api/session", headers={"Origin": ui, "X-Xenon-Activity": "1"}
            ).status_code
            == 200
        )
        headers = {"Authorization": "Bearer " + tokens["access_token"]}
        assert client.get(api, headers=headers).json()["email"] == email
        assert (
            client.patch(api, headers=headers, json={"role": "admin"}).status_code
            == 422
        )
        assert (
            client.patch(api, headers=headers, json={"name": "Updated"}).json()["name"]
            == "Updated"
        )
        assert 'value="Updated"' in client.get(ui + "/dashboard/settings").text

        def execute_fixture_sql(sql: str) -> None:
            """Update fixture data in the isolated database."""
            subprocess.run(
                [
                    "docker",
                    "exec",
                    "xenon_verify-db-1",
                    "psql",
                    "-U",
                    "postgres",
                    "-d",
                    cfg["database"]["name"],
                    "-v",
                    "ON_ERROR_STOP=1",
                    "-c",
                    sql,
                ],
                check=True,
            )

        def advance(field: str) -> None:
            """Move only the disposable session past the selected deadline."""
            assert field in {
                "last_activity_at",
                "absolute_expires_at",
                "access_expires_at",
            }
            execute_fixture_sql(
                f"UPDATE bff.web_session SET {field}=now()-interval '2 days' "
                f"WHERE keycloak_subject='{UUID(subject)}'"
            )

        pat_api = ui + "/api/pats"
        mutation = {"Origin": ui, "X-Xenon-PAT": "1"}
        spec = {
            "name": "Integration fixture",
            "expires_at": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
        }
        assert client.post(pat_api, json=spec).status_code == 403
        old_pat_page = client.get(ui + "/dashboard/pats")
        assert old_pat_page.status_code in {307, 308}
        assert old_pat_page.headers["location"] == "/dashboard/settings/pats"
        assert (
            "Create token"
            in client.get(ui + "/dashboard/settings/pats").raise_for_status().text
        )
        model_settings = client.get(
            ui + "/dashboard/settings/llm-configurations"
        ).raise_for_status()
        assert 'id="llm-configurations"' in model_settings.text, (
            "The authenticated model settings view did not render"
        )

        def issue_pat() -> tuple[str, dict[str, str]]:
            created = client.post(pat_api, headers=mutation, json=spec)
            assert created.status_code == 201, created.status_code
            assert created.headers["cache-control"] == "no-store"
            token = created.json()
            assert re.fullmatch(r"xenon_pat_[A-Za-z0-9_-]{43}", token["token"])
            return token["token_id"], {"Authorization": "Bearer " + token["token"]}

        pat_id, pat_headers = issue_pat()
        listing = client.get(pat_api).raise_for_status().json()
        assert [entry["token_id"] for entry in listing] == [pat_id]
        assert all(
            set(entry) == {"token_id", "name", "created_at", "expires_at", "revoked_at"}
            for entry in listing
        )
        assert (
            client.get(api, headers=pat_headers).raise_for_status().json()["email"]
            == email
        )
        # Chat requires an active configuration for the signed-in account.
        chat_origin = {"Origin": ui}
        llm_url = ui + "/api/llm"
        configuration = client.post(
            llm_url + "/configurations",
            headers=chat_origin,
            json={"name": "Integration mock", "provider": "mock", "model": "mock"},
        ).raise_for_status()
        assert configuration.status_code == 201
        configuration_id = configuration.json()["id"]
        active = client.put(
            llm_url + "/active",
            headers=chat_origin,
            json={"configuration_id": configuration_id},
        ).raise_for_status()
        assert active.json()["configuration"]["id"] == configuration_id

        instructions_url = llm_url + "/instructions"
        public_instructions_url = gateway + "/api/v1/llm/instructions"
        settings_url = ui + "/dashboard/settings/llm-configurations"
        assert client.get(instructions_url).raise_for_status().json() == {
            "instructions": None
        }
        assert (
            client.get(public_instructions_url, headers=pat_headers).status_code == 401
        )
        dashboard_instructions = "Use clear headings and concise examples."
        instructions_body = {"instructions": dashboard_instructions}
        assert client.put(instructions_url, json=instructions_body).status_code == 403
        saved = client.put(
            instructions_url, headers=chat_origin, json=instructions_body
        )
        assert saved.raise_for_status().json() == instructions_body
        assert saved.headers["cache-control"] == "no-store"
        assert (
            dashboard_instructions in client.get(settings_url).raise_for_status().text
        )
        assert (
            client.get(public_instructions_url, headers=headers).json()
            == instructions_body
        )

        # Exercise both the same-origin SSE proxy and public PAT gateway.
        chat_url = ui + "/api/chats"
        chat = client.post(
            chat_url, headers=chat_origin, json={"title": "Integration chat"}
        )
        assert chat.status_code == 201
        chat_id = chat.json()["id"]
        body = {
            "expected_leaf_id": None,
            "content": [{"type": "text", "text": "Hello Xenon"}],
        }
        run_key = "integration-turn"
        with client.stream(
            "POST",
            f"{chat_url}/{chat_id}/runs",
            headers=chat_origin | {"Idempotency-Key": run_key},
            json=body,
        ) as response:
            assert response.status_code == 200
            assert response.headers["content-type"].startswith("text/event-stream")
            lines = list(response.iter_lines())
            assert "event: accepted" in lines
            assert "event: delta" in lines
            terminal = json.loads(
                lines[lines.index("event: terminal") + 1].removeprefix("data: ")
            )
            user_tokens = (len(body["content"][0]["text"]) + 3) // 4
            assert terminal["status"] == "completed"
            assert terminal["simulated_usage"]
            assert (
                terminal["input_tokens"]
                == user_tokens + (len(dashboard_instructions) + 3) // 4
            )
            assert dashboard_instructions not in "\n".join(lines)
        public_chat = gateway + f"/api/v1/chats/{chat_id}"
        api_instructions = "Use one sentence."
        saved = client.put(
            public_instructions_url,
            headers=headers,
            json={"instructions": api_instructions},
        ).raise_for_status()
        assert saved.json() == {"instructions": api_instructions}
        replay = client.post(
            public_chat + "/runs",
            headers=pat_headers | {"Idempotency-Key": run_key},
            json=body,
        )
        assert replay.status_code == 200 and replay.json() == terminal
        history = client.get(f"{chat_url}/{chat_id}/messages").raise_for_status().json()
        assert [message["role"] for message in history["items"]] == [
            "user",
            "assistant",
        ]
        follow_up = {**body, "expected_leaf_id": history["leaf_id"]}
        with client.stream(
            "POST",
            f"{chat_url}/{chat_id}/runs",
            headers=chat_origin | {"Idempotency-Key": "integration-stop"},
            json=follow_up,
        ) as response:
            assert response.status_code == 200
            frames = response.iter_lines()
            assert next(frames) == "event: accepted"
            accepted = json.loads(next(frames).removeprefix("data: "))
            for line in frames:
                if line == "event: delta":
                    path = f"{chat_url}/{chat_id}/runs/{accepted['id']}/cancellation"
                    stopped = client.put(path, headers=chat_origin).raise_for_status()
                    assert stopped.json()["cancellation_requested"]
                    break
            else:
                raise AssertionError("The follow-up did not stream a delta")
            for line in frames:
                if line == "event: terminal":
                    terminal = json.loads(next(frames).removeprefix("data: "))
                    assert terminal["status"] == "cancelled"
                    break
            else:
                raise AssertionError("The stopped run did not emit a terminal event")
        partial = client.get(f"{chat_url}/{chat_id}/messages").raise_for_status().json()
        assert partial["items"][-1]["run"]["status"] == "cancelled"
        assert partial["items"][-1]["content"][0]["text"]
        original_reply = history["items"][-1]["id"]
        alternate = client.post(
            public_chat + "/runs",
            headers=pat_headers | {"Idempotency-Key": "integration-regenerate"},
            json={
                "operation": "regenerate",
                "target_message_id": original_reply,
                "expected_leaf_id": partial["leaf_id"],
            },
        ).raise_for_status()
        frames = alternate.text.splitlines()
        public_terminal = json.loads(
            frames[frames.index("event: terminal") + 1].removeprefix("data: ")
        )
        assert public_terminal["status"] == "completed"
        assert (
            public_terminal["input_tokens"]
            == user_tokens + (len(api_instructions) + 3) // 4
        )
        assert api_instructions not in alternate.text
        assert client.put(
            instructions_url, headers=chat_origin, json={"instructions": "  "}
        ).raise_for_status().json() == {"instructions": None}
        alternative_path = (
            client.get(f"{chat_url}/{chat_id}/messages").raise_for_status().json()
        )
        assert len(alternative_path["items"]) == 2
        assert (
            alternative_path["items"][-1]["versions"]["previous_id"] == original_reply
        )
        selection = f"{chat_url}/{chat_id}/selection"
        restored = client.put(
            selection,
            headers=chat_origin,
            json={
                "version_id": original_reply,
                "expected_leaf_id": alternative_path["leaf_id"],
            },
        ).raise_for_status()
        assert restored.json()["leaf_id"] == partial["leaf_id"]
        edit = client.post(
            f"{chat_url}/{chat_id}/runs",
            headers=chat_origin | {"Idempotency-Key": "integration-edit"},
            json={
                "operation": "edit",
                "target_message_id": history["items"][0]["id"],
                "expected_leaf_id": partial["leaf_id"],
                "content": [{"type": "text", "text": "Edited from the dashboard API"}],
            },
        ).raise_for_status()
        assert "event: terminal" in edit.text
        edited = client.get(f"{chat_url}/{chat_id}/messages").raise_for_status().json()
        assert (
            edited["items"][0]["versions"]["previous_id"] == history["items"][0]["id"]
        )
        assert (
            edited["items"][0]["content"][0]["text"] == "Edited from the dashboard API"
        )
        search = client.get(
            chat_url + "/search", params={"q": "Hello Xenon"}
        ).raise_for_status()
        hit = next(
            item
            for item in search.json()["items"]
            if item["message_id"] == history["items"][0]["id"]
        )
        assert "Hello Xenon" in hit["snippet"]
        preview_url = f"{chat_url}/{chat_id}/search-preview"
        preview = (
            client.get(preview_url, params={"message_id": hit["message_id"]})
            .raise_for_status()
            .json()
        )
        assert preview["history"]["leaf_id"] == partial["leaf_id"]
        assert (
            client.get(public_chat, headers=pat_headers).json()["leaf_id"]
            == edited["leaf_id"]
        )
        continued = client.put(
            preview_url,
            headers=chat_origin,
            json={
                "match_id": hit["message_id"],
                "leaf_id": preview["history"]["leaf_id"],
                "expected_leaf_id": edited["leaf_id"],
            },
        ).raise_for_status()
        assert continued.json()["leaf_id"] == partial["leaf_id"]
        current = client.get(public_chat, headers=pat_headers).raise_for_status()
        renamed = client.patch(
            public_chat,
            headers=pat_headers | {"If-Match": current.headers["etag"]},
            json={"title": "Saved integration chat"},
        )
        assert renamed.status_code == 200
        assert (
            client.delete(f"{chat_url}/{chat_id}", headers=chat_origin).status_code
            == 204
        )
        assert client.get(public_chat, headers=pat_headers).status_code == 404
        verify_projects(client, ui, gateway, pat_headers)
        legacy = client.post(gateway + "/api/v1/chat", headers=pat_headers, json={})
        assert legacy.status_code == 404

        assert client.delete(api, headers=pat_headers).status_code == 401
        execute_fixture_sql(
            f"UPDATE users SET role='admin' WHERE keycloak_subject='{UUID(subject)}'"
        )
        assert (
            client.get(api, headers=pat_headers).raise_for_status().json()["role"]
            == "admin"
        )
        assert client.delete(f"{pat_api}/{pat_id}").status_code == 403
        for _ in range(2):
            assert (
                client.delete(f"{pat_api}/{pat_id}", headers=mutation).status_code
                == 204
            )
        assert client.get(api, headers=pat_headers).status_code == 401
        assert client.get(pat_api).raise_for_status().json()[0]["revoked_at"]

        expired_pat_id, expired_headers = issue_pat()
        assert re.fullmatch(r"pat_[0-9a-f]{32}", expired_pat_id)
        execute_fixture_sql(
            "UPDATE personal_access_tokens SET expires_at=now()-interval '1 second' "
            f"WHERE token_id='{expired_pat_id}' AND user_id=(SELECT user_id FROM users "
            f"WHERE keycloak_subject='{UUID(subject)}')"
        )
        assert client.get(api, headers=expired_headers).status_code == 401
        _, live_pat_headers = issue_pat()

        advance("access_expires_at")
        with ThreadPoolExecutor(max_workers=3) as executor:
            responses = list(executor.map(client.get, [ui + "/dashboard/settings"] * 3))
            assert all(
                r.status_code == 200 and 'value="Updated"' in r.text for r in responses
            )
        sessions = users + "/" + subject + "/sessions"
        assert client.get(sessions, headers=authorization).raise_for_status().json()
        advance(expire)
        assert client.get(ui + "/api/session").status_code == 401
        for _ in range(a["sweep_seconds"] * 2 + 5):
            if (
                not client.get(sessions, headers=authorization)
                .raise_for_status()
                .json()
            ):
                break
            time.sleep(1)
        else:
            raise AssertionError("Keycloak SSO survived the worker deadline")
        deleted = client.delete(api, headers=headers)
        assert deleted.status_code == 204, deleted.status_code
        assert client.get(api, headers=headers).status_code == 403
        assert client.get(api, headers=live_pat_headers).status_code == 401
        assert client.get(ui + "/api/session").status_code == 401
        assert (
            client.get(users + "/" + subject, headers=authorization).status_code == 404
        )
    finally:
        client.delete(users + "/" + subject, headers=authorization)
        client.close()


if __name__ == "__main__":
    for field in ("last_activity_at", "absolute_expires_at"):
        verify(field)
