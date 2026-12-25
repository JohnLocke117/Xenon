"""Normalize provider-specific model metadata and cache the external catalog."""

import json
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from threading import Lock
from time import monotonic
from typing import Literal, Protocol

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

MODELS_DEV_URL = "https://models.dev/api.json"
MAX_CATALOG_BYTES = 32 * 1024 * 1024
type Freshness = Literal["fresh", "stale", "unavailable"]


class ModelMetadata(BaseModel):
    """Reference metadata. Missing information is represented by null."""

    model_config = ConfigDict(frozen=True)
    provider: str
    id: str
    name: str
    family: str | None = None
    context_window: int | None = Field(default=None, gt=0)
    max_input_tokens: int | None = Field(default=None, gt=0)
    max_output_tokens: int | None = Field(default=None, gt=0)
    input_price: Decimal | None = Field(default=None, ge=0)
    output_price: Decimal | None = Field(default=None, ge=0)
    cached_input_price: Decimal | None = Field(default=None, ge=0)
    cache_write_price: Decimal | None = Field(default=None, ge=0)
    currency: Literal["USD"] = "USD"
    pricing_unit: Literal["million_tokens"] = "million_tokens"
    reasoning: bool | None = None
    tools: bool | None = None
    structured_output: bool | None = None
    temperature: bool | None = None
    attachments: bool | None = None
    input_modalities: tuple[str, ...] | None = None
    output_modalities: tuple[str, ...] | None = None


class MetadataResult(BaseModel):
    """Supply source and freshness alongside a catalog or single model."""

    source: Literal["models.dev"] = "models.dev"
    retrieved_at: datetime | None
    freshness: Freshness


class ModelList(MetadataResult):
    models: list[ModelMetadata]


class ModelDetail(MetadataResult):
    model: ModelMetadata | None


def normalize(provider: str, model_id: str, raw: dict[str, object]) -> ModelMetadata:
    limit = raw.get("limit")
    cost = raw.get("cost")
    modalities = raw.get("modalities")
    if not isinstance(limit, dict):
        limit = {}
    if not isinstance(cost, dict):
        cost = {}
    if not isinstance(modalities, dict):
        modalities = {}
    return ModelMetadata.model_validate(
        {
            "provider": provider,
            "id": model_id,
            "name": raw.get("name", model_id),
            "family": raw.get("family"),
            "context_window": limit.get("context"),
            "max_input_tokens": limit.get("input"),
            "max_output_tokens": limit.get("output"),
            "input_price": cost.get("input"),
            "output_price": cost.get("output"),
            "cached_input_price": cost.get("cache_read"),
            "cache_write_price": cost.get("cache_write"),
            "reasoning": raw.get("reasoning"),
            "tools": raw.get("tool_call"),
            "structured_output": raw.get("structured_output"),
            "temperature": raw.get("temperature"),
            "attachments": raw.get("attachment"),
            "input_modalities": modalities.get("input"),
            "output_modalities": modalities.get("output"),
        },
        strict=True,
    )


type Catalog = dict[tuple[str, str], ModelMetadata]


def parse_catalog(raw: object) -> Catalog:
    """Normalize only the OpenRouter branch of the live v1 catalog."""
    if not isinstance(raw, dict) or not isinstance(provider := raw.get("openrouter"), dict):
        raise ValueError("Missing OpenRouter metadata")
    if not isinstance(models := provider.get("models"), dict) or not models:
        raise ValueError("Missing OpenRouter models")
    result: Catalog = {}
    for model_id, model in models.items():
        if (
            not isinstance(model_id, str)
            or not isinstance(model, dict)
            or model_id != model.get("id")
        ):
            raise ValueError("Invalid OpenRouter model identity")
        prepared = dict(model)
        if isinstance(cost := prepared.get("cost"), dict):
            prepared["cost"] = {
                key: Decimal(value) if type(value) is int else value for key, value in cost.items()
            }
        if isinstance(modalities := prepared.get("modalities"), dict):
            prepared["modalities"] = {
                key: tuple(values) if isinstance(values, list) else values
                for key, values in modalities.items()
            }
        result["openrouter", model_id] = normalize("openrouter", model_id, prepared)
    return result


class MetadataSource(Protocol):
    """Provide normalized catalog entries for a metadata source."""

    def fetch(self) -> Catalog: ...


class ModelsDevMetadataSource:
    """Read the official Models.dev endpoint without inference credentials."""

    def fetch(self) -> Catalog:
        deadline = monotonic() + 4
        with httpx.Client(timeout=2, follow_redirects=False, trust_env=False) as client:
            with client.stream("GET", MODELS_DEV_URL) as response:
                response.raise_for_status()
                body = bytearray()
                for chunk in response.iter_bytes():
                    body.extend(chunk)
                    if len(body) > MAX_CATALOG_BYTES:
                        raise ValueError("Catalog exceeds size limit")
                    if monotonic() > deadline:
                        raise ValueError("Catalog download timed out")
        raw = json.loads(body, parse_float=Decimal)
        return parse_catalog(raw)


@dataclass(frozen=True)
class CachedCatalog:
    models: Catalog
    retrieved_at: datetime
    fetched_at: float


class ModelMetadataResolver:
    """Refresh on demand and retain the last valid catalog on an outage."""

    def __init__(self, source: MetadataSource) -> None:
        self.source = source
        self.lock = Lock()
        self.cached: CachedCatalog | None = None
        self.retry_at = 0.0

    def peek(self, provider: str, model: str) -> ModelMetadata | None:
        """Read the last catalog without performing I/O at chat admission."""
        cached = self.cached
        return cached.models.get((provider, model)) if cached else None

    def catalog(self, ttl: float) -> tuple[Catalog, MetadataResult]:
        with self.lock:
            cached = self.cached
            now = monotonic()
            if (cached is None or now - cached.fetched_at >= ttl) and now >= self.retry_at:
                for _ in range(2):
                    try:
                        models = self.source.fetch()
                    except httpx.HTTPError, ValueError, ValidationError:
                        continue
                    cached = CachedCatalog(models, datetime.now(UTC), monotonic())
                    self.cached = cached
                    break
                else:
                    self.retry_at = monotonic() + min(ttl, 30)
            if cached is None:
                return {}, MetadataResult(retrieved_at=None, freshness="unavailable")
            freshness: Freshness = "fresh" if monotonic() - cached.fetched_at < ttl else "stale"
            return cached.models, MetadataResult(
                retrieved_at=cached.retrieved_at, freshness=freshness
            )

    def models(self, provider: str, ttl: float) -> ModelList:
        models, source = self.catalog(ttl)
        return ModelList(
            **source.model_dump(),
            models=sorted(
                (model for (kind, _), model in models.items() if kind == provider),
                key=lambda model: (model.name.casefold(), model.id),
            ),
        )

    def model(self, provider: str, model: str, ttl: float) -> ModelDetail:
        models, source = self.catalog(ttl)
        entry = models.get((provider, model))
        return ModelDetail(
            retrieved_at=source.retrieved_at,
            freshness=source.freshness if entry else "unavailable",
            model=entry,
        )


metadata = ModelMetadataResolver(ModelsDevMetadataSource())
