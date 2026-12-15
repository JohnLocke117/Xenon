"""Add personal access tokens."""

import sqlalchemy as sa

from alembic import op

revision = "a46cf36dab21"
down_revision = "8712a2173daa"


def upgrade() -> None:
    """Create the PAT table and owner index."""
    op.create_table(
        "personal_access_tokens",
        sa.Column("token_id", sa.String(), primary_key=True),
        sa.Column(
            "user_id",
            sa.String(),
            sa.ForeignKey("users.user_id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("name", sa.String(255), nullable=False),
        sa.Column("token_hash", sa.LargeBinary(), unique=True, nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_personal_access_tokens_user_id", "personal_access_tokens", ["user_id"])


def downgrade() -> None:
    """Remove personal access tokens."""
    op.drop_table("personal_access_tokens")
