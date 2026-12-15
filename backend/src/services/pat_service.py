"""Issue, revoke and authenticate Xenon personal access tokens."""

import hashlib
import re
import secrets
from collections.abc import Sequence
from datetime import datetime

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from src.db.models.personal_access_token import PersonalAccessToken
from src.db.models.user import User
from src.exceptions.exceptions import ForbiddenError, NotFoundError, UnauthorizedError
from src.services.deletion import require_active

PAT_PREFIX = "xenon_pat_"
PAT_PATTERN = re.compile(r"xenon_pat_[A-Za-z0-9_-]{43}")


def create_pat(
    db: Session, user_id: str, name: str, expires_at: datetime
) -> tuple[PersonalAccessToken, str]:
    """Issue a token while serializing creation with account deletion."""
    if db.get(User, user_id, with_for_update=True) is None:
        raise ForbiddenError("No linked account")
    require_active(db, user_id)
    token = PAT_PREFIX + secrets.token_urlsafe(32)
    entry = PersonalAccessToken(
        user_id=user_id,
        name=name,
        expires_at=expires_at,
        token_hash=hashlib.sha256(token.encode()).digest(),
    )
    db.add(entry)
    db.flush()
    return entry, token


def list_pats(db: Session, user_id: str) -> Sequence[PersonalAccessToken]:
    """List tokens for the caller, newest first."""
    return db.scalars(
        select(PersonalAccessToken)
        .where(PersonalAccessToken.user_id == user_id)
        .order_by(PersonalAccessToken.created_at.desc(), PersonalAccessToken.token_id.desc())
    ).all()


def revoke_pat(db: Session, user_id: str, token_id: str) -> None:
    """Record revocation while preserving the first revocation time."""
    revoked_id = db.scalar(
        update(PersonalAccessToken)
        .where(PersonalAccessToken.user_id == user_id, PersonalAccessToken.token_id == token_id)
        .values(revoked_at=func.coalesce(PersonalAccessToken.revoked_at, func.now()))
        .returning(PersonalAccessToken.token_id)
    )
    if revoked_id is None:
        raise NotFoundError("Personal access token not found")


def authenticate_pat(db: Session, token: str) -> User:
    """Look up the owner and current role of a usable token."""
    if PAT_PATTERN.fullmatch(token) is None:
        raise UnauthorizedError("Invalid personal access token")
    user = db.scalar(
        select(User)
        .join(PersonalAccessToken, PersonalAccessToken.user_id == User.user_id)
        .where(
            PersonalAccessToken.token_hash == hashlib.sha256(token.encode()).digest(),
            PersonalAccessToken.expires_at > func.now(),
            PersonalAccessToken.revoked_at.is_(None),
        )
    )
    if user is None:
        raise UnauthorizedError("Invalid personal access token")
    return user
