"""
Expose REST API endpoints for the authenticated user's Xenon profile
"""

from fastapi import APIRouter, Response

from src.api.deps import DbSession
from src.api.models.user_model import UserPatch, UserResponse
from src.api.public.deps import KeycloakPrincipalDep, PrincipalDep
from src.db.models.user import User
from src.exceptions.exceptions import UnauthorizedError
from src.services.deletion import request_deletion

router = APIRouter()


@router.get("/users/me", response_model=UserResponse)
def get_me(principal: PrincipalDep, db: DbSession) -> UserResponse:
    """
    Return the authenticated user's Xenon profile

    Args:
        principal: The Xenon identity resolved by the authentication dependency
        db: The database session for this request

    Returns:
        The user's ID, email, name, and role

    Raises:
        UnauthorizedError: The authenticated user's account no longer exists
    """

    user = db.get(User, principal.user_id)

    if user is None:
        raise UnauthorizedError("The Xenon account no longer exists")

    return UserResponse.model_validate(user)


@router.patch("/users/me")
def update_me(body: UserPatch, principal: PrincipalDep, db: DbSession) -> UserResponse:
    """Persist only the authenticated user's local display name."""
    user = db.get_one(User, principal.user_id)
    user.name = body.name
    profile = UserResponse.model_validate(user)
    db.commit()
    return profile


@router.delete("/users/me", status_code=204, responses={202: {"description": "Deletion pending"}})
def delete_me(principal: KeycloakPrincipalDep, db: DbSession) -> Response:
    """Permanently remove the caller's Xenon and Keycloak accounts."""
    return Response(status_code=204 if request_deletion(db, principal.user_id) else 202)
