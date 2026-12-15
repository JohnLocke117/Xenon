"""
Provide authentication dependencies for business REST API routes.

Read the bearer token, validate it, and resolve its Keycloak identity
to a local Xenon user.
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
from src.services.user_service import get_user

bearer = HTTPBearer(auto_error=False)

# Credentials extracted from the request's Authorization header
BearerCredentials = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]


def verified_claims(credentials: BearerCredentials) -> Claims:
    """Verify all user credentials before resolving local state."""
    if credentials is None or len(credentials.credentials) > 16384:
        raise UnauthorizedError("Bearer authentication is required")
    return validate_access_token(credentials.credentials)


Identity = Annotated[Claims, Depends(verified_claims)]


def get_principal(identity: Identity, db: DbSession) -> Principal:
    """Resolve current application privileges on every request."""
    user = get_user(db, keycloak_subject=identity.subject)
    cfg = settings.config.auth
    if identity.client == cfg.test_client:
        if identity.email != cfg.test_email or (user and user.role != UserRole.BASIC):
            raise ForbiddenError("Only the disposable test user is allowed")
    if user is None:
        raise ForbiddenError("No linked account")
    require_active(db, user.user_id)
    return Principal(user_id=user.user_id, role=user.role)


PrincipalDep = Annotated[Principal, Depends(get_principal)]
