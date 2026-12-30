"""Persist personal chat resources, their message trees, and generation attempts."""

from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from src.db.base import Base

type ContentPart = dict[str, str]
type RunStatus = Literal["pending", "running", "completed", "failed", "cancelled", "interrupted"]
ACTIVE_STATUSES = ("pending", "running")
ACTIVE_SQL = "status IN ('pending', 'running')"


class Timestamps:
    """Apply the common creation and modification timestamps."""

    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Resource(Timestamps, Base):
    """Store owner and kind for an independently managed resource."""

    __tablename__ = "resource"
    __table_args__ = (Index("ix_resource_owner", "owner_user_id", "kind"),)

    id: Mapped[UUID] = mapped_column(primary_key=True)
    owner_user_id: Mapped[str] = mapped_column(ForeignKey("users.user_id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String(32))


class Project(Timestamps, Base):
    """Group an account's conversations and supply project instructions."""

    __tablename__ = "project"

    id: Mapped[UUID] = mapped_column(
        ForeignKey("resource.id", ondelete="CASCADE"), primary_key=True
    )
    name: Mapped[str] = mapped_column(String(120))
    instructions: Mapped[str | None] = mapped_column(Text)


class Chat(Timestamps, Base):
    """Store conversation metadata and the shared selected leaf."""

    __tablename__ = "chat"
    __table_args__ = (
        ForeignKeyConstraint(
            ["id", "leaf_id"],
            ["message.chat_id", "message.id"],
            name="fk_chat_leaf",
            use_alter=True,
        ),
        Index("ix_chat_activity", "last_activity_at", "id"),
        Index("ix_chat_project_activity", "project_id", "last_activity_at", "id"),
        Index("ix_chat_search", text("to_tsvector('simple', title)"), postgresql_using="gin"),
    )

    id: Mapped[UUID] = mapped_column(
        ForeignKey("resource.id", ondelete="CASCADE"), primary_key=True
    )
    project_id: Mapped[UUID | None] = mapped_column(ForeignKey("project.id", ondelete="SET NULL"))
    title: Mapped[str] = mapped_column(String(255))
    leaf_id: Mapped[UUID | None]
    default_model: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_activity_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    revision: Mapped[int] = mapped_column(server_default=text("1"))


class Message(Timestamps, Base):
    """Store one conversation node with an immutable parent."""

    __tablename__ = "message"
    __table_args__ = (
        UniqueConstraint("chat_id", "id", name="uq_message_chat_id"),
        ForeignKeyConstraint(
            ["chat_id", "parent_message_id"],
            ["message.chat_id", "message.id"],
            name="fk_message_parent",
        ),
        CheckConstraint("parent_message_id IS DISTINCT FROM id", name="ck_message_parent"),
        CheckConstraint("role IN ('user', 'assistant')", name="ck_message_role"),
        CheckConstraint("jsonb_typeof(content) = 'array'", name="ck_message_content"),
        Index("ix_message_parent", "chat_id", "parent_message_id"),
        Index(
            "ix_message_search",
            text(
                "jsonb_to_tsvector('simple', "
                "jsonb_path_query_array(content, '$[*].text'), '[\"string\"]')"
            ),
            postgresql_using="gin",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    chat_id: Mapped[UUID] = mapped_column(ForeignKey("chat.id", ondelete="CASCADE"))
    parent_message_id: Mapped[UUID | None]
    role: Mapped[Literal["user", "assistant"]] = mapped_column(String(16))
    content: Mapped[list[ContentPart]] = mapped_column(JSONB)


class GenerationRun(Timestamps, Base):
    """Store the execution state and provenance of one assistant response."""

    __tablename__ = "generation_run"
    __table_args__ = (
        UniqueConstraint("chat_id", "idempotency_key", name="uq_run_idempotency"),
        ForeignKeyConstraint(
            ["chat_id", "input_leaf_id"],
            ["message.chat_id", "message.id"],
            name="fk_run_input",
        ),
        ForeignKeyConstraint(
            ["chat_id", "output_message_id"],
            ["message.chat_id", "message.id"],
            name="fk_run_output",
        ),
        CheckConstraint(
            "status IN ('pending', 'running', 'completed', 'failed', 'cancelled', 'interrupted')",
            name="ck_run_status",
        ),
        Index("ix_run_active_chat", "chat_id", unique=True, postgresql_where=text(ACTIVE_SQL)),
        Index("ix_run_active_lease", "lease_expires_at", postgresql_where=text(ACTIVE_SQL)),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    chat_id: Mapped[UUID] = mapped_column(ForeignKey("chat.id", ondelete="CASCADE"))
    input_leaf_id: Mapped[UUID]
    output_message_id: Mapped[UUID] = mapped_column(unique=True)
    provider: Mapped[str] = mapped_column(String(64))
    model: Mapped[str] = mapped_column(String(255))
    configuration_id: Mapped[UUID | None]
    configuration_version: Mapped[int | None]
    credential_version: Mapped[int | None]
    actual_model: Mapped[str | None] = mapped_column(String(255))
    effective_config: Mapped[dict[str, object]] = mapped_column(JSONB)
    context_message_ids: Mapped[list[str] | None] = mapped_column(JSONB(none_as_null=True))
    context_metadata: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))
    status: Mapped[RunStatus] = mapped_column(String(16))
    finish_reason: Mapped[str | None] = mapped_column(String(64))
    input_tokens: Mapped[int | None]
    output_tokens: Mapped[int | None]
    simulated_usage: Mapped[bool | None]
    cost_usd: Mapped[Decimal | None] = mapped_column(Numeric(20, 10))
    elapsed_ms: Mapped[float | None]
    first_chunk_ms: Mapped[float | None]
    problem: Mapped[dict[str, object] | None] = mapped_column(JSONB(none_as_null=True))
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancellation_requested_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    lease_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    idempotency_key: Mapped[str] = mapped_column(String(200))
    request_fingerprint: Mapped[str] = mapped_column(Text)


class BranchResume(Timestamps, Base):
    """Remember the most recently selected leaf under a message version."""

    __tablename__ = "branch_resume"
    __table_args__ = (
        UniqueConstraint("chat_id", "version_id", name="uq_branch_resume_version"),
        Index("ix_branch_resume_chat_leaf", "chat_id", "leaf_id"),
        ForeignKeyConstraint(
            ["chat_id", "version_id"],
            ["message.chat_id", "message.id"],
            name="fk_branch_resume_version",
        ),
        ForeignKeyConstraint(
            ["chat_id", "leaf_id"],
            ["message.chat_id", "message.id"],
            name="fk_branch_resume_leaf",
        ),
    )

    id: Mapped[UUID] = mapped_column(primary_key=True)
    chat_id: Mapped[UUID] = mapped_column(ForeignKey("chat.id", ondelete="CASCADE"))
    version_id: Mapped[UUID]
    leaf_id: Mapped[UUID]
