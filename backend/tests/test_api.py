"""Exercise the HTTP contract with an isolated database and a stub identity provider."""

import os
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

with patch.dict(
    os.environ,
    {
        "DB_PASSWORD": "fixture",
        "BFF_SERVICE_TOKEN": "b" * 40,
        "KEYCLOAK_MANAGEMENT_CLIENT_SECRET": "k" * 40,
    },
):
    from main import app
    from src.auth.keycloak import Claims
    from src.config.settings import settings
    from src.db.base import Base
    from src.db.session import get_db


class ApiTests(unittest.TestCase):
    def setUp(self) -> None:
        engine = create_engine(
            "sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False}
        )
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(
            engine,
            tables=[
                Base.metadata.tables[name]
                for name in ("users", "personal_access_tokens", "llm_runtime_settings")
            ],
        )
        with engine.begin() as connection:
            connection.execute(text("CREATE TABLE account_deletion (user_id TEXT PRIMARY KEY)"))

        def database():
            with Session(engine) as session:
                yield session

        app.dependency_overrides[get_db] = database
        self.addCleanup(app.dependency_overrides.pop, get_db)
        self.client = TestClient(app, raise_server_exceptions=False)
        self.addCleanup(self.client.close)
        self.identity = Claims(
            "subject", settings.config.auth.web_client, "alice@example.invalid", "Alice", True
        )
        self.verify = patch(
            "src.api.public.deps.validate_access_token", return_value=self.identity
        ).start()
        self.addCleanup(patch.stopall)
        self.user = {"Authorization": "Bearer fixture"}
        self.bff = {**self.user, "X-BFF-Service-Token": settings.secrets.BFF_SERVICE_TOKEN}

    def provision(self):
        return self.client.post("/auth/provision", headers=self.bff)

    def test_profile_requires_a_linked_identity(self) -> None:
        path = "/api/v1/users/me"
        missing = self.client.get(path)
        self.assertEqual(missing.status_code, 401)
        self.assertEqual(missing.headers["WWW-Authenticate"], "Bearer")
        self.assertEqual(self.client.get(path, headers=self.user).status_code, 403)
        self.assertEqual(self.provision().status_code, 201)
        self.assertEqual(self.provision().status_code, 200)
        self.assertEqual(self.client.get(path, headers=self.user).json()["name"], "Alice")
        invalid = self.client.patch(path, headers=self.user, json={"role": "admin"})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(invalid.headers["content-type"], "application/problem+json")
        updated = self.client.patch(path, headers=self.user, json={"name": "Updated"})
        self.assertEqual(updated.json()["name"], "Updated")
        self.assertEqual(self.client.get(path, headers=self.user).json()["name"], "Updated")

    def test_internal_pat_routes_require_bff_and_limit_secret_exposure(self) -> None:
        self.assertEqual(self.client.post("/auth/provision", headers=self.user).status_code, 401)
        self.assertEqual(self.provision().status_code, 201)
        self.assertEqual(self.client.get("/auth/pats", headers=self.user).status_code, 401)
        result = self.client.post(
            "/auth/pats",
            headers=self.bff,
            json={
                "name": "Laptop",
                "expires_at": (datetime.now(UTC) + timedelta(days=1)).isoformat(),
            },
        )
        self.assertEqual(result.status_code, 201)
        self.assertEqual(result.headers["cache-control"], "no-store")
        token = result.json()
        listed = self.client.get("/auth/pats", headers=self.bff).json()
        self.assertEqual(listed[0]["token_id"], token["token_id"])
        self.assertNotIn("token", listed[0])
        pat = {"Authorization": f"Bearer {token['token']}"}
        self.assertEqual(self.client.get("/api/v1/users/me", headers=pat).status_code, 200)
        self.assertEqual(self.client.delete("/api/v1/users/me", headers=pat).status_code, 401)
        self.assertEqual(
            self.client.delete(f"/auth/pats/{token['token_id']}", headers=self.bff).status_code,
            204,
        )
        self.assertEqual(self.client.get("/api/v1/users/me", headers=pat).status_code, 401)

    def test_readiness_status_and_unexpected_error_redaction(self) -> None:
        self.assertEqual(self.provision().status_code, 201)
        self.assertEqual(self.client.get("/api/v1/health", headers=self.user).status_code, 200)
        for state, code in (("up", 200), ("down", 503)):
            with patch(
                "src.api.public.routers.system.CHECKS",
                [("postgres", lambda state=state: {"status": state})],
            ):
                response = self.client.get("/api/v1/readiness", headers=self.user)
            self.assertEqual(response.status_code, code)
            self.assertEqual(response.json()["checks"]["postgres"]["status"], state)
        self.verify.side_effect = RuntimeError("private diagnostic")
        with self.assertLogs("src.exceptions.handlers", level="ERROR"):
            response = self.client.get("/api/v1/health", headers=self.user)
        self.assertEqual(response.status_code, 500)
        self.assertNotIn("private diagnostic", response.text)

    def test_account_deletion_reports_pending_and_completed(self) -> None:
        self.assertEqual(self.provision().status_code, 201)
        with patch("src.api.public.routers.users.request_deletion", side_effect=[False, True]):
            for expected in (202, 204):
                response = self.client.delete("/api/v1/users/me", headers=self.user)
                self.assertEqual(response.status_code, expected)


class RuntimeTests(unittest.TestCase):
    def test_access_log_does_not_leak_callback_query(self) -> None:
        import logging

        from src.utils.logging import UvicornAccessLogFilter

        access_filter = UvicornAccessLogFilter()
        for status, level in [(200, logging.INFO), (401, logging.WARNING), (503, logging.ERROR)]:
            with self.subTest(status=status):
                record = logging.LogRecord(
                    "uvicorn.access",
                    logging.INFO,
                    __file__,
                    1,
                    '%s - "%s %s HTTP/%s" %d',
                    ("127.0.0.1", "GET", "/callback?code=private", "1.1", status),
                    None,
                )
                self.assertTrue(access_filter.filter(record))
                self.assertEqual(record.levelno, level)
                self.assertNotIn("private", record.getMessage())

    def test_database_probe_responds_to_connection_loss(self) -> None:
        from sqlalchemy.exc import OperationalError

        from src.db.health import check_postgres

        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        with patch("src.db.health.engine", engine):
            self.assertEqual(check_postgres(), {"status": "up"})
        unavailable = OperationalError("connect", {}, RuntimeError("private"))
        with (
            patch("src.db.health.engine.connect", side_effect=unavailable),
            self.assertLogs("src.db.health", level="ERROR"),
        ):
            self.assertEqual(
                check_postgres(),
                {"status": "down", "detail": "Database Unreachable"},
            )
