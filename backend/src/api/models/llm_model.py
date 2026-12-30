"""Validate configuration requests and expose only public configuration fields."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, SecretStr, StringConstraints

from src.api.models.chat_model import validate_storable_text
from src.config.llm import MAX_INSTRUCTION_CHARS


class AccountInstructions(BaseModel):
    """Read or replace the signed-in account's optional custom instructions."""

    model_config = ConfigDict(extra="forbid")
    instructions: (
        Annotated[
            str,
            StringConstraints(max_length=MAX_INSTRUCTION_CHARS),
            AfterValidator(validate_storable_text),
        ]
        | None
    )


type ProviderType = Literal["openrouter", "mock"]
type ConfigName = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)
]
type ModelId = Annotated[
    str,
    StringConstraints(min_length=1, max_length=255, pattern=r"^[A-Za-z0-9~][A-Za-z0-9_~.:/-]*$"),
]
type APIKey = Annotated[SecretStr, Field(min_length=1, max_length=512)]


class InferenceParameters(BaseModel):
    """The optional text generation parameters understood by the prototype."""

    model_config = ConfigDict(extra="forbid", frozen=True)
    temperature: float | None = Field(default=None, ge=0, le=2)
    max_output_tokens: int | None = Field(default=None, gt=0, le=2_000_000)


class ConfigurationFields(BaseModel):
    """Editable metadata for a saved configuration."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    name: ConfigName
    description: str | None = Field(default=None, max_length=1000)
    model: ModelId
    parameters: InferenceParameters = Field(default_factory=InferenceParameters)


class ConfigurationCreate(ConfigurationFields):
    """Create a configuration and optionally its dedicated write-only key."""

    provider: ProviderType
    api_key: APIKey | None = None


class ConfigurationUpdate(ConfigurationFields):
    """Replace editable fields using the version last seen by the caller."""

    version: int = Field(ge=1)


class CredentialInput(BaseModel):
    """Accept an API key without returning it in a response."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    api_key: APIKey


class ConnectionTest(BaseModel):
    """Test either a newly typed key or an existing configuration's credentials."""

    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    provider: ProviderType
    api_key: APIKey | None = None
    configuration_id: str | None = Field(default=None, max_length=37)


class ConfigurationView(ConfigurationFields):
    """Return a configuration without any stored credential material."""

    id: str
    provider: ProviderType
    has_credential: bool
    version: int
    created_at: datetime
    updated_at: datetime


class ActiveConfiguration(BaseModel):
    """Report the active selection and whether changing it is currently blocked."""

    configuration: ConfigurationView | None
    switching_blocked: bool


class Activation(BaseModel):
    """Set the active selection to a configuration or explicitly clear it."""

    model_config = ConfigDict(extra="forbid")
    configuration_id: str | None = Field(max_length=37)
