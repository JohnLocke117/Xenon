"""Persist user-owned LLM settings and separately encrypted credentials."""

from datetime import datetime
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    LargeBinary,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.db.base import Base
from src.db.models.chat import Timestamps


class LLMCredential(Timestamps, Base):
    """Store encrypted API credentials and the versions needed to use them."""

    __tablename__ = "llm_credentials"
    __table_args__ = (
        UniqueConstraint("owner_id", "provider", "id"),
        UniqueConstraint("key_version", "nonce"),
        CheckConstraint("credential_type = 'api_key'"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    provider: Mapped[str] = mapped_column(String(32))
    credential_type: Mapped[str] = mapped_column(String(32), default="api_key")
    ciphertext: Mapped[bytes] = mapped_column(LargeBinary, deferred=True, deferred_raiseload=True)
    nonce: Mapped[bytes] = mapped_column(LargeBinary, deferred=True, deferred_raiseload=True)
    key_version: Mapped[str] = mapped_column(String(32))
    version: Mapped[int] = mapped_column(default=1)


class LLMConfiguration(Timestamps, Base):
    """Store a named provider and its validated, non-secret settings."""

    __tablename__ = "llm_configurations"
    __table_args__ = (
        UniqueConstraint("owner_id", "id"),
        ForeignKeyConstraint(
            ["owner_id", "provider", "credential_id"],
            ["llm_credentials.owner_id", "llm_credentials.provider", "llm_credentials.id"],
            name="fk_llm_config_owned_credential",
            deferrable=True,
            initially="DEFERRED",
        ),
        CheckConstraint(
            "(provider <> 'mock' OR credential_id IS NULL) AND "
            "(provider <> 'openrouter' OR credential_id IS NOT NULL)"
        ),
        UniqueConstraint("credential_id"),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    owner_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"))
    name: Mapped[str] = mapped_column(String(120))
    description: Mapped[str | None] = mapped_column(String(1000))
    provider: Mapped[str] = mapped_column(String(32))
    model: Mapped[str] = mapped_column(String(255))
    credential_id: Mapped[UUID | None]
    provider_settings: Mapped[dict[str, object]] = mapped_column(JSONB)
    parameters: Mapped[dict[str, object]] = mapped_column(JSONB)
    version: Mapped[int] = mapped_column(default=1)


class LLMRuntimeSettings(Base):
    """Keep the single active configuration reference for an owner."""

    __tablename__ = "llm_runtime_settings"
    __table_args__ = (
        ForeignKeyConstraint(
            ["owner_id", "active_configuration_id"],
            ["llm_configurations.owner_id", "llm_configurations.id"],
            name="fk_llm_active_owned_config",
            deferrable=True,
            initially="DEFERRED",
        ),
    )

    owner_id: Mapped[str] = mapped_column(
        ForeignKey("users.user_id", ondelete="CASCADE"), primary_key=True
    )
    active_configuration_id: Mapped[UUID | None]
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
