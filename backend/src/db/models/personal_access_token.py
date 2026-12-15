"""Digest-backed personal access tokens owned by Xenon users."""

from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, LargeBinary, String, func
from sqlalchemy.orm import Mapped, mapped_column

from src.db.base import Base
from src.db.generate_uuid import new_uuid


class PersonalAccessToken(Base):
    """Persist token metadata and a digest of the credential."""

    __tablename__ = "personal_access_tokens"

    token_id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: new_uuid("pat"))
    user_id: Mapped[str] = mapped_column(
        ForeignKey("users.user_id", ondelete="CASCADE"), index=True
    )
    name: Mapped[str] = mapped_column(String(255))
    token_hash: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
