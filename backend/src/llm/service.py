"""Resolve providers and their persisted, non-secret configuration."""

from dataclasses import dataclass

from src.config.llm import LLMSettings, MockSettings

from .mock import MockProvider
from .provider import Provider, ProviderError


@dataclass(frozen=True)
class ProviderConfiguration:
    """Record the provider and model selected when a run is admitted."""

    provider: str
    model: str
    settings: dict[str, object]


def snapshot_provider(settings: LLMSettings) -> ProviderConfiguration:
    """Capture the selected provider with its allowlisted effective settings."""
    if settings.llm_provider == "mock":
        mock = MockSettings.model_validate(settings.model_dump())
        return ProviderConfiguration("mock", "mock", mock.model_dump())
    raise ProviderError(503, "provider_unavailable", "No chat provider is configured.")


def load_provider(name: str, settings: dict[str, object]) -> Provider:
    """Select and validate the adapter using the run's stored configuration."""
    if name == "mock":
        return MockProvider(MockSettings.model_validate(settings))
    raise ProviderError(503, "provider_unavailable", "The selected chat provider is unavailable.")
