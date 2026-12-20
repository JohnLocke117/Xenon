"""Select a provider for the application's chat generation path."""

from src.config.llm import LLMSettings

from .mock import MockProvider
from .provider import Provider, ProviderError


def select_provider(settings: LLMSettings) -> Provider:
    """Resolve the configured provider without falling back after an error."""
    if settings.llm_provider == "mock":
        return MockProvider(settings)
    raise ProviderError(503, "provider_unavailable", "No chat provider is configured.")
