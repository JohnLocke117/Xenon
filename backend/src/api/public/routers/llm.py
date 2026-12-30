"""Manage user-owned LLM configurations and provider metadata."""

from fastapi import APIRouter, Response, status

from src.api.deps import DbSession, SettingsDep
from src.api.models.llm_model import (
    AccountInstructions,
    Activation,
    ActiveConfiguration,
    ConfigurationCreate,
    ConfigurationFields,
    ConfigurationUpdate,
    ConfigurationView,
    ConnectionTest,
    CredentialInput,
    InferenceParameters,
    ModelId,
    ProviderType,
)
from src.api.public.deps import KeycloakPrincipalDep, PrincipalDep
from src.db.models.user import User
from src.llm.metadata import ModelDetail, ModelList, metadata
from src.llm.openrouter import test_connection
from src.llm.provider import ProviderError
from src.services.llm_configurations import ConfigurationService, providers, require_provider, view
from src.services.resources import lock_active_owner

router = APIRouter(prefix="/api/v1/llm", tags=["llm"])


def validate_parameters(
    provider: str,
    body: ConfigurationFields,
    settings: SettingsDep,
    previous: InferenceParameters | None = None,
) -> None:
    """Use reference metadata to gate optional model-specific controls."""
    params = body.parameters
    if provider != "openrouter" or params == previous or not params.model_dump(exclude_none=True):
        return
    item = metadata.model(provider, body.model, settings.llm.llm_metadata_ttl_seconds).model
    if (
        params.temperature is not None
        and (previous is None or previous.temperature != params.temperature)
        and (item is None or item.temperature is not True)
    ):
        raise ProviderError(422, "temperature_unconfirmed", "Temperature support is unconfirmed.")
    if (
        params.max_output_tokens is not None
        and (previous is None or previous.max_output_tokens != params.max_output_tokens)
        and item is not None
        and item.max_output_tokens is not None
        and params.max_output_tokens > item.max_output_tokens
    ):
        raise ProviderError(422, "output_limit", "Maximum output tokens exceeds the model limit.")


@router.get("/instructions")
def get_instructions(
    principal: KeycloakPrincipalDep, db: DbSession, response: Response
) -> AccountInstructions:
    """Read instructions for the authenticated account."""
    response.headers["Cache-Control"] = "no-store"
    return AccountInstructions(instructions=db.get_one(User, principal.user_id).custom_instructions)


@router.put("/instructions")
def set_instructions(
    body: AccountInstructions, principal: KeycloakPrincipalDep, db: DbSession, response: Response
) -> AccountInstructions:
    """Replace or clear the caller's instructions for future admissions."""
    lock_active_owner(db, principal.user_id, exclusive=True)
    user = db.get_one(User, principal.user_id, populate_existing=True)
    user.custom_instructions = (body.instructions or "").strip() or None
    result = AccountInstructions(instructions=user.custom_instructions)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("/providers")
def provider_types(_: PrincipalDep, settings: SettingsDep) -> tuple[ProviderType, ...]:
    return providers(settings)


@router.get("/models/{provider}")
def list_models(provider: ProviderType, _: PrincipalDep, settings: SettingsDep) -> ModelList:
    require_provider(settings, provider)
    if provider == "mock":
        return ModelList(models=[], freshness="unavailable", retrieved_at=None)
    return metadata.models(provider, settings.llm.llm_metadata_ttl_seconds)


@router.get("/models/{provider}/detail")
def model_detail(
    provider: ProviderType, model_id: ModelId, _: PrincipalDep, settings: SettingsDep
) -> ModelDetail:
    require_provider(settings, provider)
    if provider == "mock":
        return ModelDetail(model=None, freshness="unavailable", retrieved_at=None)
    return metadata.model(provider, model_id, settings.llm.llm_metadata_ttl_seconds)


@router.get("/active")
def active(
    principal: PrincipalDep, settings: SettingsDep, db: DbSession, response: Response
) -> ActiveConfiguration:
    response.headers["Cache-Control"] = "no-store"
    return ConfigurationService(db, principal.user_id, settings).active()


@router.put("/active")
def activate(
    body: Activation, principal: KeycloakPrincipalDep, settings: SettingsDep, db: DbSession
) -> ActiveConfiguration:
    result = ConfigurationService(db, principal.user_id, settings).set_active(body.configuration_id)
    db.commit()
    return result


@router.get("/configurations")
def list_configs(
    principal: PrincipalDep, settings: SettingsDep, db: DbSession, response: Response
) -> list[ConfigurationView]:
    response.headers["Cache-Control"] = "no-store"
    return ConfigurationService(db, principal.user_id, settings).repository.list()


@router.post("/configurations", status_code=status.HTTP_201_CREATED)
def create_config(
    body: ConfigurationCreate, principal: KeycloakPrincipalDep, settings: SettingsDep, db: DbSession
) -> ConfigurationView:
    require_provider(settings, body.provider)
    validate_parameters(body.provider, body, settings)
    result = ConfigurationService(db, principal.user_id, settings).create(body)
    db.commit()
    return result


@router.get("/configurations/{config_id}")
def get_config(
    config_id: str,
    principal: PrincipalDep,
    settings: SettingsDep,
    db: DbSession,
    response: Response,
) -> ConfigurationView:
    response.headers["Cache-Control"] = "no-store"
    return view(ConfigurationService(db, principal.user_id, settings).repository.get(config_id))


@router.patch("/configurations/{config_id}")
def update_config(
    config_id: str,
    body: ConfigurationUpdate,
    principal: KeycloakPrincipalDep,
    settings: SettingsDep,
    db: DbSession,
) -> ConfigurationView:
    service = ConfigurationService(db, principal.user_id, settings)
    saved = service.repository.get(config_id)
    previous = (
        InferenceParameters.model_validate(saved.parameters) if saved.model == body.model else None
    )
    validate_parameters(saved.provider, body, settings, previous)
    result = service.update(config_id, body)
    db.commit()
    return result


@router.delete("/configurations/{config_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_config(
    config_id: str, principal: KeycloakPrincipalDep, settings: SettingsDep, db: DbSession
) -> None:
    ConfigurationService(db, principal.user_id, settings).delete(config_id)
    db.commit()


@router.put("/configurations/{config_id}/credential")
def replace_key(
    config_id: str,
    body: CredentialInput,
    principal: KeycloakPrincipalDep,
    settings: SettingsDep,
    db: DbSession,
) -> ConfigurationView:
    result = ConfigurationService(db, principal.user_id, settings).replace_key(
        config_id, body.api_key
    )
    db.commit()
    return result


@router.post("/test-connection")
def check_connection(
    body: ConnectionTest, principal: KeycloakPrincipalDep, settings: SettingsDep, db: DbSession
) -> dict[str, bool]:
    require_provider(settings, body.provider)
    key = body.api_key
    if body.configuration_id is not None:
        if key is not None:
            raise ProviderError(
                422, "invalid_credential", "Choose a saved configuration or enter a key."
            )
        service = ConfigurationService(db, principal.user_id, settings)
        config = service.repository.get(body.configuration_id)
        if config.provider != body.provider:
            raise ProviderError(
                422, "provider_mismatch", "The configuration uses a different provider."
            )
        key, _ = service.key(config)
    db.rollback()
    if body.provider == "openrouter":
        if key is None:
            raise ProviderError(422, "invalid_credential", "Enter an OpenRouter API key.")
        test_connection(key)
    elif key is not None:
        raise ProviderError(422, "invalid_credential", "The mock provider uses no API key.")
    return {"authenticated": True}
