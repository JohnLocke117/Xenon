"""Remember the last selected leaf for message versions at a fork."""

import sqlalchemy as sa

from alembic import op

revision = "ede10add8c06"
down_revision = "c18aa342b5fe"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create chat-owned branch resume positions."""
    op.create_table(
        "branch_resume",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column(
            "chat_id", sa.Uuid(), sa.ForeignKey("chat.id", ondelete="CASCADE"), nullable=False
        ),
        sa.Column("version_id", sa.Uuid(), nullable=False),
        sa.Column("leaf_id", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.UniqueConstraint("chat_id", "version_id", name="uq_branch_resume_version"),
        sa.ForeignKeyConstraint(
            ["chat_id", "version_id"],
            ["message.chat_id", "message.id"],
            name="fk_branch_resume_version",
        ),
        sa.ForeignKeyConstraint(
            ["chat_id", "leaf_id"],
            ["message.chat_id", "message.id"],
            name="fk_branch_resume_leaf",
        ),
    )


def downgrade() -> None:
    """Remove branch positions while retaining saved messages."""
    op.drop_table("branch_resume")
