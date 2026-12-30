"""Validate personal project settings and public responses."""

from datetime import datetime
from typing import Annotated, Self

from pydantic import AfterValidator, BaseModel, ConfigDict, StringConstraints, model_validator

from src.api.models.chat_model import validate_storable_text
from src.config.llm import MAX_INSTRUCTION_CHARS

type ProjectName = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=120),
    AfterValidator(validate_storable_text),
]
type ProjectInstructions = Annotated[
    str, StringConstraints(max_length=MAX_INSTRUCTION_CHARS), AfterValidator(validate_storable_text)
]


class ProjectCreate(BaseModel):
    """Create a project with optional instructions."""

    model_config = ConfigDict(extra="forbid")
    name: ProjectName
    instructions: ProjectInstructions | None = None


class ProjectPatch(BaseModel):
    """Change the specified project settings."""

    model_config = ConfigDict(extra="forbid")
    name: ProjectName | None = None
    instructions: ProjectInstructions | None = None

    @model_validator(mode="after")
    def require_changes(self) -> Self:
        """Allow clearing instructions and require a name when renaming."""
        if not self.model_fields_set or ("name" in self.model_fields_set and self.name is None):
            raise ValueError("Provide a project name or instructions")
        return self


class ProjectSummary(BaseModel):
    """Expose a project in navigation without its instruction text."""

    id: str
    name: str


class ProjectView(ProjectSummary):
    """Return owned project details."""

    instructions: str | None
    created_at: datetime
    updated_at: datetime


class ProjectPage(BaseModel):
    """Return a bounded page of projects."""

    items: list[ProjectSummary]
    next_cursor: str | None = None
