"""Authorize access to personal resources and synchronize creation with account deletion."""

from sqlalchemy import select
from sqlalchemy.orm import Session

from src.db.models import User
from src.exceptions.exceptions import NotFoundError
from src.services.deletion import require_active


def lock_active_owner(db: Session, user_id: str, *, exclusive: bool = False) -> None:
    """Hold a shared owner lock so account deletion cannot race resource creation."""
    owner = db.scalar(
        select(User.user_id)
        .where(User.user_id == user_id)
        .with_for_update(read=not exclusive, key_share=True)
    )
    if owner is None:
        raise NotFoundError("Account not found")
    require_active(db, owner)
