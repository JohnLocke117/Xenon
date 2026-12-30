"""Validate chat requests and define public representations."""

from datetime import datetime
from typing import Annotated, Literal, Self

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

from src.config.llm import MAX_MESSAGE_CHARS
from src.db.models.chat import GenerationRun, RunStatus
from src.db.resource_id import format_resource_id, parse_resource_id
from src.exceptions.problem_detail import ProblemDetail


def validate_message_id(value: str) -> str:
    """Validate a public message ID while retaining its canonical form."""
    parse_resource_id("msg", value)
    return value


def validate_storable_text(value: str) -> str:
    """Reject code points PostgreSQL cannot store in text or JSONB."""
    if "\0" in value:
        raise ValueError("Text must not contain a null character")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError as exc:
        raise ValueError("Text must be valid Unicode") from exc
    return value


def validate_project_id(value: str) -> str:
    """Require a canonical project ID in request fields."""
    parse_resource_id("proj", value)
    return value


type ProjectId = Annotated[str, AfterValidator(validate_project_id)]
type MessageId = Annotated[str, AfterValidator(validate_message_id)]
type Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=255),
    AfterValidator(validate_storable_text),
]


class TextPart(BaseModel):
    """Store a user-authored plain-text part."""

    model_config = ConfigDict(extra="forbid")
    type: Literal["text"]
    text: Annotated[
        str,
        StringConstraints(min_length=1, max_length=MAX_MESSAGE_CHARS),
        AfterValidator(validate_storable_text),
    ]


class MarkdownPart(BaseModel):
    """Store assistant-authored Markdown."""

    type: Literal["markdown"]
    text: str


type Part = Annotated[TextPart | MarkdownPart, Field(discriminator="type")]


class ChatCreate(BaseModel):
    """Create a personal conversation with an optional title."""

    model_config = ConfigDict(extra="forbid")
    title: Title = "New chat"
    project_id: ProjectId | None = None


class ChatPatch(BaseModel):
    """Update any supplied metadata fields."""

    model_config = ConfigDict(extra="forbid")
    title: Title | None = None
    archived: bool | None = None
    project_id: ProjectId | None = None

    @model_validator(mode="after")
    def require_changes(self) -> Self:
        """Reject empty updates and explicit nulls."""
        if not self.model_fields_set or any(
            getattr(self, field) is None for field in self.model_fields_set - {"project_id"}
        ):
            raise ValueError("Provide a title, archive state or project to update")
        return self


class ChatView(BaseModel):
    """Expose saved chat metadata and the selected path."""

    id: str
    title: str
    leaf_id: str | None
    project_id: str | None = None
    archived_at: datetime | None
    created_at: datetime
    updated_at: datetime
    last_activity_at: datetime
    revision: int


class ChatPage(BaseModel):
    """Return a cursor-paginated collection of chats."""

    items: list[ChatView]
    next_cursor: str | None = None


class RunCreate(BaseModel):
    """Submit an authored turn against an expected conversation leaf."""

    model_config = ConfigDict(extra="forbid")
    expected_leaf_id: MessageId | None
    content: list[TextPart] = Field(min_length=1, max_length=16)

    @model_validator(mode="after")
    def limit_text(self) -> Self:
        """Keep aggregate plain text within the provider input boundary."""
        joined = "\n".join(part.text for part in self.content)
        if not joined.strip() or len(joined) > MAX_MESSAGE_CHARS:
            raise ValueError(f"Message text must contain 1–{MAX_MESSAGE_CHARS} characters")
        return self


class EditRun(RunCreate):
    """Replace a user message on a new path and generate a reply."""

    operation: Literal["edit"]
    target_message_id: MessageId


class RegenerateRun(BaseModel):
    """Generate a sibling of an existing assistant message."""

    model_config = ConfigDict(extra="forbid")
    operation: Literal["regenerate"]
    expected_leaf_id: MessageId
    target_message_id: MessageId


type BranchRun = Annotated[EditRun | RegenerateRun, Field(discriminator="operation")]
type RunSubmission = RunCreate | BranchRun


class BranchSelection(BaseModel):
    """Select another version at a fork on the current path."""

    model_config = ConfigDict(extra="forbid")
    version_id: MessageId
    expected_leaf_id: MessageId


class RunView(BaseModel):
    """Expose the durable state of an assistant generation."""

    id: str
    chat_id: str
    input_message_id: str
    output_message_id: str
    status: RunStatus
    provider: str
    model: str
    actual_model: str | None = None
    configuration_id: str | None = None
    configuration_version: int | None = None
    credential_version: int | None = None
    cancellation_requested: bool
    finish_reason: str | None
    problem: ProblemDetail | None
    created_at: datetime
    finished_at: datetime | None
    input_tokens: int | None
    output_tokens: int | None
    simulated_usage: bool | None
    cost_usd: float | None
    elapsed_ms: float | None
    first_chunk_ms: float | None

    @classmethod
    def from_row(cls, run: GenerationRun) -> Self:
        """Project a stored generation onto the safe public fields."""
        return cls(
            id=format_resource_id("run", run.id),
            chat_id=format_resource_id("chat", run.chat_id),
            input_message_id=format_resource_id("msg", run.input_leaf_id),
            output_message_id=format_resource_id("msg", run.output_message_id),
            status=run.status,
            provider=run.provider,
            model=run.model,
            actual_model=run.actual_model,
            configuration_id=(
                format_resource_id("llmc", run.configuration_id) if run.configuration_id else None
            ),
            configuration_version=run.configuration_version,
            credential_version=run.credential_version,
            cancellation_requested=run.cancellation_requested_at is not None,
            finish_reason=run.finish_reason,
            problem=ProblemDetail.model_validate(run.problem) if run.problem is not None else None,
            created_at=run.created_at,
            finished_at=run.finished_at,
            input_tokens=run.input_tokens,
            output_tokens=run.output_tokens,
            simulated_usage=run.simulated_usage,
            cost_usd=float(run.cost_usd) if run.cost_usd is not None else None,
            elapsed_ms=run.elapsed_ms,
            first_chunk_ms=run.first_chunk_ms,
        )


class MessageVersions(BaseModel):
    """Locate a message among versions of the same turn."""

    number: int
    total: int
    previous_id: str | None
    next_id: str | None


class MessageView(BaseModel):
    """Return one saved message and its associated generation, if any."""

    id: str
    parent_message_id: str | None
    role: Literal["user", "assistant"]
    content: list[Part]
    created_at: datetime
    run: RunView | None
    versions: MessageVersions | None = None


class MessagePage(BaseModel):
    """Return a chronological page of a leaf's ancestor path."""

    leaf_id: str | None
    items: list[MessageView]
    next_cursor: str | None = None
    newer_cursor: str | None = None


class SearchHit(BaseModel):
    """Describe a title or message match with its saved destination."""

    chat_id: str
    message_id: str | None
    title: str
    snippet: str
    archived: bool


class SearchPage(BaseModel):
    """Page ranked chat search hits."""

    items: list[SearchHit]
    next_cursor: str | None = None


class SearchPreview(BaseModel):
    """Show an anchored section of a saved path without changing selection."""

    chat: ChatView
    history: MessagePage


class SearchSelection(BaseModel):
    """Continue from the path shown in a search preview."""

    model_config = ConfigDict(extra="forbid")
    match_id: MessageId
    leaf_id: MessageId
    expected_leaf_id: MessageId | None
