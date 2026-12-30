"""Select an adapter from the request-scoped configuration."""

from collections.abc import Callable
from dataclasses import dataclass, field
from uuid import UUID

from pydantic import SecretStr

from src.api.models.llm_model import InferenceParameters
from src.config.llm import MockSettings
from src.llm.mock import MockProvider
from src.llm.openrouter import OpenRouterProvider
from src.llm.provider import Provider, ProviderError


@dataclass(frozen=True)
class ProviderConfiguration:
    """Capture the chosen model and authorized key for the lifetime of one run."""

    id: UUID
    version: int
    provider: str
    model: str
    parameters: InferenceParameters
    credential_version: int | None = None
    key: SecretStr | None = field(default=None, repr=False)
    mock_settings: MockSettings | None = None
    system_instructions: str | None = field(default=None, repr=False)
    project_id: str | None = None
    project_instructions: str | None = field(default=None, repr=False)

    def public_settings(self) -> dict[str, object]:
        """Return only allowlisted settings for durable provenance."""
        if self.mock_settings is not None:
            return self.mock_settings.model_dump()
        return self.parameters.model_dump(exclude_none=True)


def mock_provider(config: ProviderConfiguration) -> Provider:
    if config.mock_settings is None:
        raise ProviderError(503, "provider_unavailable", "Mock settings are unavailable.")
    return MockProvider(config.mock_settings)


def openrouter_provider(config: ProviderConfiguration) -> Provider:
    if config.key is None:
        raise ProviderError(503, "credential_unavailable", "Add an OpenRouter API key.")
    return OpenRouterProvider(config.model, config.parameters, config.key)


PROVIDER_REGISTRY: dict[str, Callable[[ProviderConfiguration], Provider]] = {
    "mock": mock_provider,
    "openrouter": openrouter_provider,
}


def load_provider(config: ProviderConfiguration) -> Provider:
    """Build the registered adapter using only this run's configuration."""
    factory = PROVIDER_REGISTRY.get(config.provider)
    if factory is None:
        raise ProviderError(503, "provider_unavailable", "The selected provider is unavailable.")
    return factory(config)
