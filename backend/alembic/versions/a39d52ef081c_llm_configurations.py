"""Create LLM configurations, credentials, active references and run provenance."""

import sqlalchemy as sa

from alembic import op

revision = "a39d52ef081c"
down_revision = "f8ce21aa93d0"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE llm_credentials (
            id uuid PRIMARY KEY,
            owner_id varchar NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
            name varchar(120) NOT NULL,
            provider varchar(32) NOT NULL,
            credential_type varchar(32) NOT NULL CHECK (credential_type = 'api_key'),
            ciphertext bytea NOT NULL,
            nonce bytea NOT NULL,
            key_version varchar(32) NOT NULL,
            version integer NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (owner_id, provider, id),
            UNIQUE (key_version, nonce)
        )
    """)
    op.execute("""
        CREATE TABLE llm_configurations (
            id uuid PRIMARY KEY,
            owner_id varchar NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
            name varchar(120) NOT NULL,
            description varchar(1000),
            provider varchar(32) NOT NULL,
            model varchar(255) NOT NULL,
            credential_id uuid UNIQUE,
            provider_settings jsonb NOT NULL,
            parameters jsonb NOT NULL,
            version integer NOT NULL,
            created_at timestamptz NOT NULL DEFAULT now(),
            updated_at timestamptz NOT NULL DEFAULT now(),
            UNIQUE (owner_id, id),
            CHECK ((provider <> 'mock' OR credential_id IS NULL) AND
                   (provider <> 'openrouter' OR credential_id IS NOT NULL)),
            CONSTRAINT fk_llm_config_owned_credential
                FOREIGN KEY (owner_id, provider, credential_id)
                REFERENCES llm_credentials(owner_id, provider, id)
                DEFERRABLE INITIALLY DEFERRED
        )
    """)
    op.execute("""
        CREATE TABLE llm_runtime_settings (
            owner_id varchar PRIMARY KEY REFERENCES users(user_id) ON DELETE CASCADE,
            active_configuration_id uuid,
            updated_at timestamptz NOT NULL,
            CONSTRAINT fk_llm_active_owned_config
                FOREIGN KEY (owner_id, active_configuration_id)
                REFERENCES llm_configurations(owner_id, id)
                DEFERRABLE INITIALLY DEFERRED
        )
    """)
    op.execute("""
        INSERT INTO llm_runtime_settings (owner_id, updated_at)
        SELECT user_id, now() FROM users
    """)
    op.add_column("generation_run", sa.Column("configuration_id", sa.Uuid()))
    op.add_column("generation_run", sa.Column("configuration_version", sa.Integer()))
    op.add_column("generation_run", sa.Column("credential_version", sa.Integer()))
    op.add_column("generation_run", sa.Column("actual_model", sa.String(255)))


def downgrade() -> None:
    for name in ("actual_model", "credential_version", "configuration_version", "configuration_id"):
        op.drop_column("generation_run", name)
    op.drop_table("llm_runtime_settings")
    op.drop_table("llm_configurations")
    op.drop_table("llm_credentials")
