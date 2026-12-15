"""Manage personal access tokens on behalf of signed-in web users."""

from fastapi import APIRouter, Depends, Response

from src.api.deps import DbSession
from src.api.internal.deps import WebPrincipalDep, require_bff_service
from src.api.models.pat_model import PATCreate, PATCreated, PATMetadata
from src.services.pat_service import create_pat, list_pats, revoke_pat

router = APIRouter(prefix="/pats", dependencies=[Depends(require_bff_service)])


@router.post("", status_code=201)
def create(
    body: PATCreate, principal: WebPrincipalDep, db: DbSession, response: Response
) -> PATCreated:
    """Issue a token and return its secret once."""
    entry, token = create_pat(db, principal.user_id, body.name, body.expires_at)
    result = PATCreated(**PATMetadata.model_validate(entry).model_dump(), token=token)
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result


@router.get("")
def list_tokens(principal: WebPrincipalDep, db: DbSession) -> list[PATMetadata]:
    """List only the caller's token metadata."""
    return [PATMetadata.model_validate(entry) for entry in list_pats(db, principal.user_id)]


@router.delete("/{token_id}", status_code=204)
def revoke(token_id: str, principal: WebPrincipalDep, db: DbSession) -> None:
    """Revoke a token owned by the caller."""
    revoke_pat(db, principal.user_id, token_id)
    db.commit()
