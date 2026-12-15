"""
Provide authentication dependencies for business REST API routes.

Validate Keycloak and PAT credentials and resolve the current Xenon user.
"""

from typing import Annotated

from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from src.api.deps import DbSession
from src.auth.keycloak import Claims, validate_access_token
from src.auth.principal import Principal
from src.config.settings import settings
from src.db.models.user import UserRole
from src.exceptions.exceptions import ForbiddenError, UnauthorizedError
from src.services.deletion import require_active
from src.services.pat_service import PAT_PREFIX, authenticate_pat
from src.services.user_service import get_user

bearer = HTTPBearer(auto_error=False)

# Credentials extracted from the request's Authorization header
BearerCredentials = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]


def read_bearer(credentials: BearerCredentials) -> str:
    """Require a bounded bearer credential."""
    if credentials is None or len(credentials.credentials) > 16384:
        raise UnauthorizedError("Bearer authentication is required")
    return credentials.credentials


BearerToken = Annotated[str, Depends(read_bearer)]


def verified_claims(token: BearerToken) -> Claims:
    """Verify a Keycloak access token."""
    if token.startswith(PAT_PREFIX):
        raise UnauthorizedError("A Keycloak access token is required")
    return validate_access_token(token)


Identity = Annotated[Claims, Depends(verified_claims)]


def get_keycloak_principal(identity: Identity, db: DbSession) -> Principal:
    """Resolve a linked Keycloak user's current privileges."""
    user = get_user(db, keycloak_subject=identity.subject)
    cfg = settings.config.auth
    if identity.client == cfg.test_client:
        if identity.email != cfg.test_email or (user and user.role != UserRole.BASIC):
            raise ForbiddenError("Only the disposable test user is allowed")
    if user is None:
        raise ForbiddenError("No linked account")
    return active_principal(db, user.user_id, user.role)


def active_principal(db: DbSession, user_id: str, role: UserRole) -> Principal:
    """Apply the account deletion barrier to either credential type."""
    require_active(db, user_id)
    return Principal(user_id=user_id, role=role)


def get_principal(token: BearerToken, db: DbSession) -> Principal:
    """Authenticate either kind of bearer credential on business routes."""
    if token.startswith(PAT_PREFIX):
        user = authenticate_pat(db, token)
        return active_principal(db, user.user_id, user.role)
    return get_keycloak_principal(verified_claims(token), db)


PrincipalDep = Annotated[Principal, Depends(get_principal)]
KeycloakPrincipalDep = Annotated[Principal, Depends(get_keycloak_principal)]
