"""Index resume positions by chat and leaf for normal turn appends."""

from alembic import op

revision = "c2bd5afb6589"
down_revision = "ede10add8c06"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Index branch positions using the lookup performed when appending a turn."""
    op.create_index("ix_branch_resume_chat_leaf", "branch_resume", ["chat_id", "leaf_id"])


def downgrade() -> None:
    """Remove the resume lookup index."""
    op.drop_index("ix_branch_resume_chat_leaf", table_name="branch_resume")
