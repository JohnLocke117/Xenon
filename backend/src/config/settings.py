"""Central configuration for the API and Alembic."""

import os
from dataclasses import dataclass, field
from pathlib import Path

import yaml
from pydantic import Field, SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import URL

from .config_models import Config
from .llm import LLMSettings

ROOT = Path(__file__).resolve().parents[3]


class Secrets(BaseSettings):
    """Select API secrets from the process environment or local service files."""

    model_config = SettingsConfigDict(
        env_file=(ROOT / "infra/.env", ROOT / "backend/.env"),
        extra="ignore",
        hide_input_in_errors=True,
    )
    LLM_CREDENTIAL_KEY: SecretStr | None = Field(default=None, repr=False)
    LLM_CREDENTIAL_KEY_VERSION: str = Field(default="v1", pattern=r"^[a-zA-Z0-9_-]{1,32}$")
    DB_PASSWORD: str = Field(min_length=1, repr=False)
    BFF_SERVICE_TOKEN: str = Field(min_length=32, repr=False)
    KEYCLOAK_MANAGEMENT_CLIENT_SECRET: str = Field(min_length=32, repr=False)


@dataclass(frozen=True)
class Settings:
    """Validated application configuration and server credentials."""

    config: Config
    secrets: Secrets
    llm: LLMSettings = field(default_factory=LLMSettings)

    @property
    def database_url(self) -> str:
        """Escape database credentials before building a DSN."""
        db = self.config.database
        return URL.create(
            "postgresql+psycopg2",
            db.api_user,
            self.secrets.DB_PASSWORD,
            db.host,
            db.port,
            db.name,
        ).render_as_string(hide_password=False)


def load_config() -> Config:
    """Apply private Compose addresses only when running in a container."""
    raw = yaml.safe_load((ROOT / "config.yaml").read_text(encoding="utf-8"))
    if os.getenv("XENON_CONTAINER") == "1":
        for section in ("database", "server", "auth"):
            raw[section].update(raw["docker"][section])
    return Config.model_validate(raw)


settings = Settings(
    config=load_config(),
    secrets=Secrets(),
    llm=LLMSettings(_env_file=ROOT / "backend/.env"),
)


def get_settings() -> Settings:
    """Provide the process settings through FastAPI dependency injection."""
    return settings
