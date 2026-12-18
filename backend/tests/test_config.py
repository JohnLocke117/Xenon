"""Validate production configuration at the application boundary."""

import unittest
from pathlib import Path

import yaml
from pydantic import ValidationError

from src.config.config_models import Config

CONFIG = Path(__file__).resolve().parents[2] / "config.yaml"


class ConfigTests(unittest.TestCase):
    def setUp(self) -> None:
        self.raw = yaml.safe_load(CONFIG.read_text(encoding="utf-8"))
        self.raw["production"] = True
        for field in ("issuer", "jwks_url", "internal_url"):
            self.raw["auth"][field] = self.raw["auth"][field].replace("http://", "https://")

    def test_production_accepts_https_and_distinct_clients(self) -> None:
        self.assertTrue(Config.model_validate(self.raw).production)

    def test_production_rejects_http_for_each_identity_endpoint(self) -> None:
        for field in ("issuer", "jwks_url", "internal_url"):
            with self.subTest(field=field):
                safe = self.raw["auth"][field]
                self.raw["auth"][field] = safe.replace("https://", "http://")
                with self.assertRaisesRegex(ValidationError, "Production requires HTTPS"):
                    Config.model_validate(self.raw)
                self.raw["auth"][field] = safe

    def test_rejects_reusing_web_client_for_management(self) -> None:
        self.raw["auth"]["management_client"] = self.raw["auth"]["web_client"]
        with self.assertRaisesRegex(ValidationError, "Keycloak client IDs must be distinct"):
            Config.model_validate(self.raw)
