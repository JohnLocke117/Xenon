"""Token verification and profile input regressions without a running IdP."""

import os
import time
import unittest
from unittest.mock import patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from pydantic import ValidationError

with patch.dict(
    os.environ,
    {
        name: "x" * 40
        for name in (
            "DB_USER",
            "DB_PASSWORD",
            "BFF_SERVICE_TOKEN",
            "KEYCLOAK_MANAGEMENT_CLIENT_SECRET",
        )
    },
):
    from src.api.models.user_model import UserPatch
    from src.auth.keycloak import validate_access_token
    from src.config.settings import settings
    from src.exceptions.exceptions import ServiceUnavailableError, UnauthorizedError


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
