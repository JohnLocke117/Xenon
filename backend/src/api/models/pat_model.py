"""Request and response models for personal access tokens."""

from datetime import UTC, datetime, timedelta

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator


class PATCreate(BaseModel):
    """Validate the user-supplied token name and expiration."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=255)
    expires_at: AwareDatetime

    @field_validator("expires_at")
    @classmethod
    def validate_expiration(cls, value: datetime) -> datetime:
        """Require a future expiration within 90 days."""
        now = datetime.now(UTC)
        if not now < value <= now + timedelta(days=90):
            raise ValueError("Expiration must be within the next 90 days")
        return value


class PATMetadata(BaseModel):
    """Expose the user-facing metadata of a token."""

    model_config = ConfigDict(from_attributes=True)
    token_id: str
    name: str
    created_at: datetime
    expires_at: datetime
    revoked_at: datetime | None


class PATCreated(PATMetadata):
    """Include the credential in the one-time creation response."""

    token: str
