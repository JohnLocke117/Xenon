"""Index saved transcript text for conversation search."""

from alembic import op

revision = "f8ce21aa93d0"
down_revision = "c2bd5afb6589"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Create PostgreSQL full-text indexes over titles and content text."""
    op.execute("CREATE INDEX ix_chat_search ON chat USING gin (to_tsvector('simple', title))")
    op.execute("""
        CREATE INDEX ix_message_search ON message USING gin (
            jsonb_to_tsvector('simple', jsonb_path_query_array(content, '$[*].text'), '["string"]')
        )
    """)


def downgrade() -> None:
    """Remove search indexes while preserving conversations."""
    op.drop_index("ix_message_search", table_name="message")
    op.drop_index("ix_chat_search", table_name="chat")
