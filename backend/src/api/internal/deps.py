"""
Defines the dependencies for authenticating
trusted internal service requests
"""

import secrets
from typing import Annotated

from fastapi import Depends, Header

from src.api.deps import DbSession, SettingsDep
from src.api.public.deps import Identity, get_keycloak_principal
from src.auth.principal import Principal
from src.exceptions.exceptions import ForbiddenError, UnauthorizedError


def require_bff_service(
    settings: SettingsDep,
    supplied_token: Annotated[str | None, Header(alias="X-BFF-Service-Token")] = None,
) -> None:
    """
    Allow requests carrying the configured BFF Service Token

    Routes use a separate dependency for user identity.
    """

    expected_token = settings.secrets.BFF_SERVICE_TOKEN

    if supplied_token is None or not secrets.compare_digest(supplied_token, expected_token):
        raise UnauthorizedError("Invalid Service Credentials")


def get_web_principal(identity: Identity, db: DbSession, settings: SettingsDep) -> Principal:
    """Require a linked, active user of the Keycloak web client."""
    if identity.client != settings.config.auth.web_client:
        raise ForbiddenError("A web client identity is required")
    return get_keycloak_principal(identity, db)


WebPrincipalDep = Annotated[Principal, Depends(get_web_principal)]
