"""
Pydantic Models for User endpoints
"""

from pydantic import BaseModel, ConfigDict, Field

from src.db.models.user import UserRole


class UserPatch(BaseModel):
    """Allow only explicit display name changes."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(min_length=1, max_length=255)


class UserResponse(BaseModel):
    """
    Public User fields. The hashed password is never included
    """

    model_config = ConfigDict(from_attributes=True)

    user_id: str
    email: str
    name: str
    role: UserRole
