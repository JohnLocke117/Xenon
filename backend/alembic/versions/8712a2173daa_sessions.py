"""Persist private web sessions and recoverable identity deletion."""

from alembic import op

revision = "8712a2173daa"
down_revision = "86489d301713"


def upgrade() -> None:
    """Create session and deletion state with UTC-aware deadlines."""
    op.execute("""
    CREATE SCHEMA bff;
    CREATE TABLE bff.web_session (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        session_id_hash text UNIQUE NOT NULL,
        keycloak_subject text NOT NULL REFERENCES users(keycloak_subject) ON DELETE CASCADE,
        credentials text NOT NULL,
        access_expires_at timestamptz NOT NULL,
        last_activity_at timestamptz NOT NULL DEFAULT now(),
        absolute_expires_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        revoked_at timestamptz,
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        attempts int NOT NULL DEFAULT 0
    );
    CREATE INDEX session_subject ON bff.web_session(keycloak_subject);
    CREATE INDEX session_deadline ON bff.web_session(absolute_expires_at,last_activity_at);
    CREATE TABLE account_deletion (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id text UNIQUE NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
        attempts int NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
    );
    GRANT USAGE ON SCHEMA bff TO xenon_web;
    GRANT SELECT,INSERT,UPDATE,DELETE ON bff.web_session TO xenon_web;
    """)


def downgrade() -> None:
    """Remove authentication state."""
    op.execute("DROP TABLE account_deletion; DROP TABLE bff.web_session; DROP SCHEMA bff")
