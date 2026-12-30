"""Store account instructions and versioned run context metadata."""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "b1dc537c6ace"
down_revision = "a39d52ef081c"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Add optional account and run fields without rewriting historical rows."""
    op.add_column("users", sa.Column("custom_instructions", sa.Text(), nullable=True))
    op.add_column("generation_run", sa.Column("context_metadata", JSONB(), nullable=True))


def downgrade() -> None:
    """Drop only the fields introduced for context management."""
    op.drop_column("generation_run", "context_metadata")
    op.drop_column("users", "custom_instructions")
