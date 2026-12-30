"""Create owned projects and optional conversation membership."""

import sqlalchemy as sa

from alembic import op

revision = "ee012be74ac4"
down_revision = "b1dc537c6ace"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Keep existing conversations personal and preserve their saved paths."""
    op.create_table(
        "project",
        sa.Column(
            "id", sa.Uuid(), sa.ForeignKey("resource.id", ondelete="CASCADE"), primary_key=True
        ),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("instructions", sa.Text(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
    )
    op.add_column("chat", sa.Column("project_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_chat_project", "chat", "project", ["project_id"], ["id"], ondelete="SET NULL"
    )
    op.create_index("ix_chat_project_activity", "chat", ["project_id", "last_activity_at", "id"])


def downgrade() -> None:
    """Remove project membership and project records while retaining chats."""
    op.drop_index("ix_chat_project_activity", table_name="chat")
    op.drop_constraint("fk_chat_project", "chat", type_="foreignkey")
    op.drop_column("chat", "project_id")
    op.drop_table("project")
    op.execute("DELETE FROM resource WHERE kind = 'project'")
