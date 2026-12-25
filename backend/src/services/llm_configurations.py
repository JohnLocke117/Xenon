"""Manage LLM settings and resolve a consistent request-scoped configuration."""

from datetime import UTC, datetime
from typing import cast

from pydantic import SecretStr
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.api.models.llm_model import (
    ActiveConfiguration,
    ConfigurationCreate,
    ConfigurationFields,
    ConfigurationUpdate,
    ConfigurationView,
    InferenceParameters,
    ProviderType,
)
from src.config.llm import MockSettings
from src.config.settings import Settings
from src.db.models.chat import ACTIVE_STATUSES, GenerationRun, Resource
from src.db.models.llm import LLMConfiguration, LLMRuntimeSettings
from src.db.resource_id import format_resource_id, new_resource_id, parse_resource_id
from src.exceptions.exceptions import NotFoundError
from src.llm.credentials import CredentialStore, PostgresCredentialStore
from src.llm.metadata import metadata
from src.llm.provider import ProviderError
from src.llm.service import ProviderConfiguration
from src.services.chat import ChatConflict
from src.services.resources import lock_active_owner


def providers(settings: Settings) -> tuple[ProviderType, ...]:
    """Advertise the adapters enabled in this environment."""
    return ("openrouter",) if settings.config.production else ("openrouter", "mock")


def require_provider(settings: Settings, provider: ProviderType) -> None:
    if provider not in providers(settings):
        raise ProviderError(422, "provider_disabled", "This LLM provider is disabled.")


def view(config: LLMConfiguration) -> ConfigurationView:
    return ConfigurationView(
        id=format_resource_id("llmc", config.id),
        name=config.name,
        description=config.description,
        provider=cast(ProviderType, config.provider),
        model=config.model,
        parameters=InferenceParameters.model_validate(config.parameters),
        has_credential=config.credential_id is not None,
        version=config.version,
        created_at=config.created_at,
        updated_at=config.updated_at,
    )


class ConfigurationRepository:
    """Query owned settings and chat state without loading credential material."""

    def __init__(self, db: Session, owner: str) -> None:
        self.db = db
        self.owner = owner

    def get(self, public_id: str) -> LLMConfiguration:
        try:
            config_id = parse_resource_id("llmc", public_id)
        except ValueError:
            raise NotFoundError("LLM configuration not found") from None
        row = self.db.scalar(
            select(LLMConfiguration)
            .where(LLMConfiguration.id == config_id, LLMConfiguration.owner_id == self.owner)
            .execution_options(populate_existing=True)
        )
        if row is None:
            raise NotFoundError("LLM configuration not found")
        return row

    def list(self) -> list[ConfigurationView]:
        rows = self.db.scalars(
            select(LLMConfiguration)
            .where(LLMConfiguration.owner_id == self.owner)
            .order_by(LLMConfiguration.created_at.desc(), LLMConfiguration.id)
        )
        return [view(row) for row in rows]

    def runtime_settings(self) -> LLMRuntimeSettings | None:
        return self.db.get(LLMRuntimeSettings, self.owner)

    def active(self) -> LLMConfiguration | None:
        return self.db.scalar(
            select(LLMConfiguration)
            .join(
                LLMRuntimeSettings,
                LLMConfiguration.id == LLMRuntimeSettings.active_configuration_id,
            )
            .where(
                LLMRuntimeSettings.owner_id == self.owner,
                LLMConfiguration.owner_id == self.owner,
            )
        )

    def run_in_progress(self) -> bool:
        return (
            self.db.scalar(
                select(GenerationRun.id)
                .join(Resource, Resource.id == GenerationRun.chat_id)
                .where(
                    Resource.owner_user_id == self.owner, GenerationRun.status.in_(ACTIVE_STATUSES)
                )
                .limit(1)
            )
            is not None
        )


class ConfigurationService:
    """Mutate settings under the same owner lock used by chat admission."""

    def __init__(self, db: Session, owner: str, settings: Settings) -> None:
        self.db = db
        self.owner = owner
        self.settings = settings
        self.repository = ConfigurationRepository(db, owner)
        self.credentials: CredentialStore = PostgresCredentialStore(db, settings.secrets)

    def active(self) -> ActiveConfiguration:
        row = self.repository.active()
        return ActiveConfiguration(
            configuration=view(row) if row else None,
            switching_blocked=self.repository.run_in_progress(),
        )

    def set_active(self, public_id: str | None) -> ActiveConfiguration:
        lock_active_owner(self.db, self.owner, exclusive=True)
        row = self.repository.get(public_id) if public_id is not None else None
        if row is not None:
            require_provider(self.settings, cast(ProviderType, row.provider))
        pointer = self.repository.runtime_settings()
        selected = row.id if row else None
        blocked = self.repository.run_in_progress()
        if selected != (pointer.active_configuration_id if pointer else None):
            if blocked:
                raise ChatConflict(
                    "inference_in_progress",
                    "Wait for your chat response to finish before switching.",
                )
            if pointer is None:
                pointer = LLMRuntimeSettings(owner_id=self.owner)
                self.db.add(pointer)
            pointer.active_configuration_id = selected
            pointer.updated_at = datetime.now(UTC)
        return ActiveConfiguration(
            configuration=view(row) if row else None, switching_blocked=blocked
        )

    @staticmethod
    def validate_fields(provider: str, body: ConfigurationFields) -> None:
        if provider == "mock" and (
            body.model != "mock" or body.parameters.model_dump(exclude_none=True)
        ):
            raise ProviderError(
                422, "invalid_mock_settings", "Use model mock with default parameters."
            )

    def create(self, body: ConfigurationCreate) -> ConfigurationView:
        require_provider(self.settings, body.provider)
        self.validate_fields(body.provider, body)
        if (body.provider == "openrouter") != (body.api_key is not None):
            raise ProviderError(
                422, "invalid_credential", "An API key is required only for OpenRouter."
            )
        lock_active_owner(self.db, self.owner, exclusive=True)
        key = body.api_key
        credential_id = (
            self.credentials.create(self.owner, body.name, body.provider, key) if key else None
        )
        row = LLMConfiguration(
            id=new_resource_id(),
            owner_id=self.owner,
            name=body.name,
            description=body.description,
            provider=body.provider,
            model=body.model,
            credential_id=credential_id,
            provider_settings=(
                MockSettings.model_validate(self.settings.llm.model_dump()).model_dump()
                if body.provider == "mock"
                else {}
            ),
            parameters=body.parameters.model_dump(exclude_none=True),
        )
        self.db.add(row)
        self.db.flush()
        return view(row)

    def update(self, public_id: str, body: ConfigurationUpdate) -> ConfigurationView:
        lock_active_owner(self.db, self.owner, exclusive=True)
        row = self.repository.get(public_id)
        self.validate_fields(row.provider, body)
        if row.version != body.version:
            raise ChatConflict(
                "configuration_changed", "Reload this configuration before editing it."
            )
        row.name, row.description, row.model = body.name, body.description, body.model
        row.parameters = body.parameters.model_dump(exclude_none=True)
        row.version += 1
        self.db.flush()
        return view(row)

    def replace_key(self, public_id: str, key: SecretStr) -> ConfigurationView:
        lock_active_owner(self.db, self.owner, exclusive=True)
        row = self.repository.get(public_id)
        if row.credential_id is None:
            raise ProviderError(422, "credential_not_supported", "This provider uses no API key.")
        self.credentials.replace(self.owner, row.provider, row.credential_id, key)
        self.db.flush()
        return view(row)

    def delete(self, public_id: str) -> None:
        lock_active_owner(self.db, self.owner, exclusive=True)
        row = self.repository.get(public_id)
        pointer = self.repository.runtime_settings()
        if pointer and pointer.active_configuration_id == row.id:
            raise ChatConflict(
                "configuration_active", "Activate another configuration or clear this one."
            )
        self.db.delete(row)
        if row.credential_id is not None:
            self.credentials.delete(self.owner, row.provider, row.credential_id)

    def key(self, row: LLMConfiguration) -> tuple[SecretStr | None, int | None]:
        if row.credential_id is None:
            return None, None
        return self.credentials.resolve(self.owner, row.provider, row.credential_id)

    def resolve(self) -> ProviderConfiguration:
        """Resolve under the owner lock acquired by admission before creating a turn."""
        row = self.repository.active()
        if row is None:
            raise ChatConflict(
                "active_configuration_required", "Activate an LLM configuration in Settings."
            )
        require_provider(self.settings, cast(ProviderType, row.provider))
        parameters = InferenceParameters.model_validate(row.parameters)
        model = metadata.peek(row.provider, row.model)
        if parameters.temperature is not None and model is not None and model.temperature is False:
            raise ProviderError(422, "temperature_unsupported", "Remove temperature in Settings.")
        key, credential_version = self.key(row)
        return ProviderConfiguration(
            id=row.id,
            version=row.version,
            provider=row.provider,
            model=row.model,
            parameters=parameters,
            credential_version=credential_version,
            key=key,
            mock_settings=(
                MockSettings.model_validate(row.provider_settings)
                if row.provider == "mock"
                else None
            ),
        )
