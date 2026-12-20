"""Token verification and profile input regressions without a running IdP."""

import os
import time
import unittest
from datetime import UTC, datetime, timedelta
from unittest.mock import patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from pydantic import ValidationError
from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session

with patch.dict(
    os.environ,
    {
        name: "x" * 40
        for name in (
            "DB_PASSWORD",
            "BFF_SERVICE_TOKEN",
            "KEYCLOAK_MANAGEMENT_CLIENT_SECRET",
        )
    },
):
    from src.api.models.pat_model import PATCreate, PATMetadata
    from src.api.models.user_model import UserPatch
    from src.api.public.deps import get_principal
    from src.auth.keycloak import validate_access_token
    from src.config.settings import settings
    from src.db.base import Base
    from src.db.models.user import User, UserRole
    from src.exceptions.exceptions import (
        ForbiddenError,
        NotFoundError,
        ServiceUnavailableError,
        UnauthorizedError,
    )
    from src.services.pat_service import authenticate_pat, create_pat, list_pats, revoke_pat


class AuthenticationTests(unittest.TestCase):
    """Use real RSA signatures with an isolated JWKS resolver."""

    def setUp(self) -> None:
        """Prepare valid access claims."""
        self.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cfg = settings.config.auth
        now = int(time.time())
        self.claims = {
            "iss": cfg.issuer,
            "aud": [cfg.audience],
            "sub": "fixture",
            "azp": cfg.web_client,
            "typ": "Bearer",
            "exp": now + 300,
            "iat": now,
        }
        resolver = patch("src.auth.keycloak.get_jwks_client")
        self.lookup = resolver.start().return_value.get_signing_key_from_jwt
        self.addCleanup(resolver.stop)
        self.lookup.return_value.key = self.key.public_key()

    def token(self) -> str:
        """Sign the current fixture."""
        return jwt.encode(self.claims, self.key, algorithm="RS256", headers={"kid": "test"})

    def test_valid(self) -> None:
        """Accept a valid access JWT and no implicit verified email."""
        claims = validate_access_token(self.token())
        self.assertEqual(claims.subject, "fixture")
        self.assertFalse(claims.verified)

    def test_rejections(self) -> None:
        """Reject invalid types, lifetime, clients and signatures."""
        for name, value in {
            "iss": "other",
            "exp": 0,
            "iat": time.time() + 600,
            "aud": "other",
            "azp": "other",
            "typ": "ID",
            "sub": " ",
        }.items():
            with (
                self.subTest(name=name),
                patch.dict(self.claims, {name: value}),
                self.assertRaises(UnauthorizedError),
            ):
                validate_access_token(self.token())
        self.lookup.return_value.key = rsa.generate_private_key(
            public_exponent=65537, key_size=2048
        ).public_key()
        with self.assertRaises(UnauthorizedError):
            validate_access_token(self.token())
        self.lookup.side_effect = jwt.exceptions.PyJWKClientConnectionError("offline")
        with self.assertRaises(ServiceUnavailableError):
            validate_access_token(self.token())

    def test_retired_device_client_is_rejected(self) -> None:
        """Previously issued device-flow tokens must no longer authenticate."""
        self.claims["azp"] = "xenon-api-test"
        with self.assertRaises(UnauthorizedError):
            validate_access_token(self.token())

    def test_profile(self) -> None:
        """Validate allowed fields at the API boundary."""
        for payload in ({"name": " "}, {"name": "x", "role": "admin"}, {"user_id": "other"}, {}):
            with self.assertRaises(ValidationError):
                UserPatch.model_validate(payload)
        self.assertEqual(UserPatch(name=" Alice ").name, "Alice")


class DeletionTests(unittest.TestCase):
    """Check that a Keycloak outage preserves the pending job."""

    def test_pending_retry(self) -> None:
        """Persist retry state before removing any local user."""
        from unittest.mock import MagicMock

        from src.services.deletion import complete

        db = MagicMock()
        db.execute.return_value.first.return_value = ("fixture", 0)
        with (
            patch("src.services.deletion.remove_identity", side_effect=TimeoutError),
            self.assertLogs("src.services.deletion", level="ERROR"),
        ):
            self.assertFalse(complete(db, "user"))
        self.assertIn("UPDATE account_deletion", str(db.execute.call_args.args[0]))
        db.commit.assert_called_once()
        with patch("src.services.deletion.remove_identity"):
            self.assertTrue(complete(db, "user"))
        self.assertIn("DELETE FROM users", str(db.execute.call_args.args[0]))


class PersonalAccessTokenTests(unittest.TestCase):
    """Exercise token ownership, metadata and account state."""

    def test_input(self) -> None:
        """Reject blank names and out-of-range or timezone-naive expiration."""
        now = datetime.now(UTC)
        expires = now + timedelta(days=1)
        self.assertEqual(PATCreate(name=" Laptop ", expires_at=expires).name, "Laptop")
        for name, expiry in (
            (" ", expires),
            ("x" * 256, expires),
            ("Laptop", now),
            ("Laptop", now + timedelta(days=91)),
            ("Laptop", expires.replace(tzinfo=None)),
        ):
            with self.subTest(name=name, expires_at=expiry), self.assertRaises(ValidationError):
                PATCreate(name=name, expires_at=expiry)

    def test_token_lifecycle(self) -> None:
        """Check owner isolation and current role through the PAT authentication path."""
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Base.metadata.create_all(
            engine,
            tables=[Base.metadata.tables[name] for name in ("users", "personal_access_tokens")],
        )
        with Session(engine) as db:
            db.execute(text("CREATE TABLE account_deletion (user_id TEXT PRIMARY KEY)"))
            owner = User(
                user_id="owner", keycloak_subject="owner", email="a@example.invalid", name="A"
            )
            other = User(
                user_id="other", keycloak_subject="other", email="b@example.invalid", name="B"
            )
            db.add_all([owner, other])
            db.commit()
            entry, token = create_pat(db, "owner", "Laptop", datetime.now(UTC) + timedelta(days=1))
            token_id = entry.token_id
            self.assertRegex(token, r"^xenon_pat_[A-Za-z0-9_-]{43}$")
            self.assertEqual(len(entry.token_hash), 32)
            self.assertNotIn(token, PATMetadata.model_validate(entry).model_dump().values())
            db.commit()

            self.assertEqual(list_pats(db, "other"), [])
            with self.assertRaises(NotFoundError):
                revoke_pat(db, "other", token_id)
            self.assertEqual(get_principal(token, db).role, UserRole.BASIC)
            owner.role = UserRole.ADMIN
            db.commit()
            self.assertEqual(get_principal(token, db).role, UserRole.ADMIN)
            db.execute(text("INSERT INTO account_deletion VALUES ('owner')"))
            with self.assertRaises(ForbiddenError):
                get_principal(token, db)
            db.rollback()

            for _ in range(2):
                revoke_pat(db, "owner", token_id)
                db.commit()
                with self.assertRaises(UnauthorizedError):
                    authenticate_pat(db, token)
            with self.assertRaises(UnauthorizedError):
                authenticate_pat(db, "xenon_pat_bad")
