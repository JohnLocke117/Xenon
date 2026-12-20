"""Define the provider boundary and normalized generation contract."""

from collections.abc import AsyncGenerator
from typing import Annotated, Literal, Protocol

from pydantic import BaseModel, Field, StringConstraints

from src.exceptions.base import AppException


class Message(BaseModel):
    """A provider-independent conversation turn."""

    role: Literal["user", "assistant"]
    content: Annotated[str, StringConstraints(min_length=1, max_length=16_000)]


class ChatRequest(BaseModel):
    """A bounded conversation snapshot supplied by the caller."""

    messages: list[Message] = Field(min_length=1, max_length=40)
    stream: bool = False


class Usage(BaseModel):
    """Usage and cost, when reported by the provider."""

    input_tokens: int | None = None
    output_tokens: int | None = None
    simulated: bool = False
    cost_usd: float | None = None


class Start(BaseModel):
    """Identify a generation before sending text."""

    type: Literal["start"] = "start"
    request_id: str
    model: str


class Delta(BaseModel):
    """Append text to the current response."""

    type: Literal["delta"] = "delta"
    text: str


class Done(BaseModel):
    """Report generation completion and measured timings."""

    type: Literal["done"] = "done"
    finish_reason: Literal["stop", "length"]
    usage: Usage
    elapsed_ms: float
    first_chunk_ms: float | None


class ChatResponse(BaseModel):
    """Return a complete generation using the same metadata as streaming."""

    request_id: str
    model: str
    text: str
    completion: Done


class ProviderError(AppException):
    """Carry a safe problem description across the HTTP and streaming boundaries."""

    def __init__(self, status: int, code: str, detail: str) -> None:
        """Set the normalized status and machine-readable error code."""
        self.status_code = status
        self.title = "Chat generation failed"
        super().__init__(detail, extensions={"code": code})


type Event = Start | Delta | Done


class Provider(Protocol):
    """Produce a normalized stream for either API response mode."""

    def generate(self, request: ChatRequest) -> AsyncGenerator[Event]:
        """Open a generation, raising known setup errors before returning."""
        ...
