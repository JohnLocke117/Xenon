"""
Pydantic Definitions of Valid Configurations loaded from
the global `config.yaml`

When adding a new field in `config.yaml`, add the type in
the corresponding class

To add a new section, define a new Config Class and add to
the final `Config` class
"""

from typing import Self

from pydantic import BaseModel, NonNegativeInt, PositiveInt, model_validator


class AppConfig(BaseModel):
    """
    General Application Configuration
    """

    name: str
    version: str


class ServerConfig(BaseModel):
    """
    Backend FastAPI Server Configuration
    """

    host: str
    port: int


class AuthConfig(BaseModel):
    """
    Trusted Keycloak Settings for API authentication

    Attributes:
        issuer: The exact issuer value accepted in access tokens
        audience: The audience that identifies the Xenon REST API
        jwks_url: The trusted endpoint used to fetch public signing keys
    """

    issuer: str
    audience: str
    jwks_url: str
    internal_url: str
    realm: str
    web_client: str
    management_client: str
    test_client: str
    test_email: str
    enable_test_client: bool
    admin_emails: list[str]
    jwks_cache_seconds: PositiveInt
    timeout_seconds: PositiveInt
    clock_skew_seconds: NonNegativeInt
    access_seconds: PositiveInt
    sweep_seconds: PositiveInt
    retry_limit: PositiveInt


class DatabaseConfig(BaseModel):
    """Postgres connection settings."""

    api_user: str
    host: str
    port: PositiveInt
    name: str


class Config(BaseModel):
    """
    Collect the application settings loaded from config.yaml

    Attributes:
        app: The application specific (name, version) settings
        server: The backend server settings
        auth: The Keycloak token-validation settings
    """

    app: AppConfig
    server: ServerConfig
    auth: AuthConfig
    database: DatabaseConfig
    production: bool

    @model_validator(mode="after")
    def check_production(self) -> Self:
        """Refuse unsafe issuer and test settings at startup."""
        auth = self.auth
        if self.production and (
            auth.enable_test_client
            or not all(
                value.startswith("https://")
                for value in (auth.issuer, auth.jwks_url, auth.internal_url)
            )
        ):
            raise ValueError("Production requires HTTPS and disabled test credentials")
        if len({auth.web_client, auth.test_client, auth.management_client}) != 3:
            raise ValueError("Keycloak client IDs must be distinct")
        return self
