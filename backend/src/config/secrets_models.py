"""Backend secrets."""

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Secrets(BaseSettings):
    """Read only backend credentials."""

    model_config = SettingsConfigDict(extra="ignore")
    DB_USER: str
    DB_PASSWORD: str
    BFF_SERVICE_TOKEN: str = Field(min_length=32)
    KEYCLOAK_MANAGEMENT_CLIENT_SECRET: str = Field(min_length=32)
