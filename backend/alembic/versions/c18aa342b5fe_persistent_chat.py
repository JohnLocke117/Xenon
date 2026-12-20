"""Create the resource registry and persistent conversation tables."""

from alembic import op

revision = "c18aa342b5fe"
down_revision = "a46cf36dab21"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Install the chat schema and its constraints."""
    op.execute("""
CREATE TABLE resource (
    id UUID NOT NULL,
    owner_user_id VARCHAR NOT NULL,
    kind VARCHAR(32) NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    FOREIGN KEY(owner_user_id) REFERENCES users (user_id) ON DELETE CASCADE
);

CREATE TABLE chat (
    id UUID NOT NULL,
    title VARCHAR(255) NOT NULL,
    leaf_id UUID,
    default_model JSONB,
    archived_at TIMESTAMP WITH TIME ZONE,
    last_activity_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    revision INTEGER DEFAULT 1 NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    FOREIGN KEY(id) REFERENCES resource (id) ON DELETE CASCADE
);

CREATE TABLE message (
    id UUID NOT NULL,
    chat_id UUID NOT NULL,
    parent_message_id UUID,
    role VARCHAR(16) NOT NULL,
    content JSONB NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_message_chat_id UNIQUE (chat_id, id),
    CONSTRAINT fk_message_parent FOREIGN KEY(chat_id, parent_message_id)
        REFERENCES message (chat_id, id),
    CONSTRAINT ck_message_parent CHECK (parent_message_id IS DISTINCT FROM id),
    CONSTRAINT ck_message_role CHECK (role IN ('user', 'assistant')),
    CONSTRAINT ck_message_content CHECK (jsonb_typeof(content) = 'array'),
    FOREIGN KEY(chat_id) REFERENCES chat (id) ON DELETE CASCADE
);

CREATE TABLE generation_run (
    id UUID NOT NULL,
    chat_id UUID NOT NULL,
    input_leaf_id UUID NOT NULL,
    output_message_id UUID NOT NULL,
    provider VARCHAR(64) NOT NULL,
    model VARCHAR(255) NOT NULL,
    effective_config JSONB NOT NULL,
    context_message_ids JSONB,
    status VARCHAR(16) NOT NULL,
    finish_reason VARCHAR(64),
    input_tokens INTEGER,
    output_tokens INTEGER,
    simulated_usage BOOLEAN,
    cost_usd NUMERIC(20, 10),
    elapsed_ms FLOAT,
    first_chunk_ms FLOAT,
    problem JSONB,
    started_at TIMESTAMP WITH TIME ZONE,
    finished_at TIMESTAMP WITH TIME ZONE,
    cancellation_requested_at TIMESTAMP WITH TIME ZONE,
    lease_expires_at TIMESTAMP WITH TIME ZONE,
    idempotency_key VARCHAR(200) NOT NULL,
    request_fingerprint TEXT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT now() NOT NULL,
    PRIMARY KEY (id),
    CONSTRAINT uq_run_idempotency UNIQUE (chat_id, idempotency_key),
    CONSTRAINT fk_run_input FOREIGN KEY(chat_id, input_leaf_id) REFERENCES message (chat_id, id),
    CONSTRAINT fk_run_output FOREIGN KEY(chat_id, output_message_id)
        REFERENCES message (chat_id, id),
    CONSTRAINT ck_run_status CHECK (
        status IN ('pending', 'running', 'completed', 'failed', 'cancelled', 'interrupted')
    ),
    FOREIGN KEY(chat_id) REFERENCES chat (id) ON DELETE CASCADE,
    UNIQUE (output_message_id)
);

ALTER TABLE chat ADD CONSTRAINT fk_chat_leaf FOREIGN KEY(id, leaf_id)
    REFERENCES message (chat_id, id);

CREATE INDEX ix_resource_owner ON resource (owner_user_id, kind);

CREATE INDEX ix_chat_activity ON chat (last_activity_at, id);

CREATE INDEX ix_message_parent ON message (chat_id, parent_message_id);

CREATE UNIQUE INDEX ix_run_active_chat ON generation_run (chat_id)
    WHERE status IN ('pending', 'running');

CREATE INDEX ix_run_active_lease ON generation_run (lease_expires_at)
    WHERE status IN ('pending', 'running');
    """)


def downgrade() -> None:
    """Remove conversation storage in dependency order."""
    op.execute("""
        ALTER TABLE chat DROP CONSTRAINT fk_chat_leaf;
        DROP TABLE generation_run;
        DROP TABLE message;
        DROP TABLE chat;
        DROP TABLE resource;
    """)
