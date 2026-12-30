"""Define the provider boundary and normalized generation contract."""

from collections.abc import AsyncGenerator
from decimal import Decimal
from typing import Annotated, Literal, Protocol

from pydantic import BaseModel, Field, StringConstraints

from src.config.llm import CONTEXT_MESSAGE_LIMIT, MAX_MESSAGE_CHARS, MAX_SYSTEM_INSTRUCTION_CHARS
from src.exceptions.base import AppException


class Message(BaseModel):
    """A provider-independent conversation turn."""

    role: Literal["user", "assistant"]
    content: Annotated[str, StringConstraints(min_length=1, max_length=MAX_MESSAGE_CHARS)]


class ChatRequest(BaseModel):
    """Bounded model context prepared by the generation service."""

    messages: list[Message] = Field(min_length=1, max_length=CONTEXT_MESSAGE_LIMIT)
    system_instructions: str | None = Field(
        default=None, min_length=1, max_length=MAX_SYSTEM_INSTRUCTION_CHARS, repr=False
    )
    max_output_tokens: int = Field(gt=0)


class Usage(BaseModel):
    """Usage and cost, when reported by the provider."""

    input_tokens: int | None = None
    output_tokens: int | None = None
    simulated: bool = False
    cost_usd: Decimal | None = None


class Delta(BaseModel):
    """Append text to the current response."""

    type: Literal["delta"] = "delta"
    text: str


class Done(BaseModel):
    """Report generation completion and measured timings."""

    type: Literal["done"] = "done"
    finish_reason: Literal["stop", "length"]
    usage: Usage
    actual_model: str | None = None
    elapsed_ms: float
    first_chunk_ms: float | None


class ProviderError(AppException):
    """Carry a safe problem description across the HTTP and streaming boundaries."""

    def __init__(self, status: int, code: str, detail: str) -> None:
        """Set the normalized status and machine-readable error code."""
        self.status_code = status
        self.title = "Chat generation failed"
        super().__init__(detail, extensions={"code": code})


type Event = Delta | Done


class Provider(Protocol):
    """Produce a normalized stream from prepared model context."""

    def generate(self, request: ChatRequest) -> AsyncGenerator[Event]:
        """Open a generation, raising known setup errors before returning."""
        ...
