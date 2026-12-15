"""Trusted BFF provisioning using verified Keycloak claims."""

from fastapi import APIRouter, Depends, Response

from src.api.deps import DbSession, SettingsDep
from src.api.internal.deps import require_bff_service
from src.api.models.user_model import UserResponse
from src.api.public.deps import Identity
from src.exceptions.exceptions import ConflictError, ForbiddenError
from src.services.deletion import require_active
from src.services.user_service import create_user, get_user

router = APIRouter(dependencies=[Depends(require_bff_service)])


@router.post("/provision", include_in_schema=False)
def provision(
    identity: Identity, db: DbSession, settings: SettingsDep, response: Response
) -> UserResponse:
    """Create once per subject, even if login callbacks race."""
    if (
        identity.client != settings.config.auth.web_client
        or not identity.email
        or not identity.name
    ):
        raise ForbiddenError("Invalid provisioning identity")
    user = get_user(db, keycloak_subject=identity.subject)
    if user is None:
        try:
            user = create_user(
                db,
                keycloak_subject=identity.subject,
                email=identity.email,
                name=identity.name,
                verified=identity.verified,
            )
            response.status_code = 201
        except ConflictError:
            user = get_user(db, keycloak_subject=identity.subject)
            if user is None:
                raise
    require_active(db, user.user_id)
    profile = UserResponse.model_validate(user)
    db.commit()
    return profile
