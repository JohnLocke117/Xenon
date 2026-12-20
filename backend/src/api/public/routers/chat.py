"""Expose authenticated generation as JSON or newline-delimited JSON."""

import logging
from collections.abc import AsyncGenerator, AsyncIterator
from contextlib import aclosing
from typing import Annotated

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlalchemy.orm import Session

from src.api.deps import SettingsDep
from src.api.public.deps import BearerToken, get_principal
from src.auth.principal import Principal
from src.db.session import get_db
from src.exceptions.problem_detail import ProblemDetail
from src.llm.provider import ChatRequest, ChatResponse, Delta, Done, Event, ProviderError, Start
from src.llm.service import select_provider

logger = logging.getLogger(__name__)


def authenticate_chat(
    token: BearerToken,
    db: Annotated[Session, Depends(get_db, scope="function")],
) -> Principal:
    """Release the authentication database session before generation streams."""
    return get_principal(token, db)


router = APIRouter(prefix="/api/v1", dependencies=[Depends(authenticate_chat)])


class ErrorEvent(BaseModel):
    """Carry the same problem details after HTTP headers have been sent."""

    type: str = "error"
    problem: ProblemDetail


async def event_lines(events: AsyncGenerator[Event]) -> AsyncIterator[str]:
    """Encode a stream, preserving text and closing the provider on cancellation."""
    async with aclosing(events):
        try:
            async for event in events:
                yield event.model_dump_json() + "\n"
        except ProviderError as exc:
            yield ErrorEvent(problem=exc.to_problem()).model_dump_json() + "\n"
        except Exception:
            logger.exception("Chat stream failed")
            error = ProviderError(502, "provider_error", "The model stopped unexpectedly.")
            yield ErrorEvent(problem=error.to_problem()).model_dump_json() + "\n"


async def collect(events: AsyncGenerator[Event]) -> ChatResponse:
    """Collect the same normalized events for clients that request JSON."""
    start = None
    chunks: list[str] = []
    async with aclosing(events):
        async for event in events:
            if isinstance(event, Start):
                start = event
            elif isinstance(event, Delta):
                chunks.append(event.text)
            elif isinstance(event, Done) and start is not None:
                return ChatResponse(
                    request_id=start.request_id,
                    model=start.model,
                    text="".join(chunks),
                    completion=event,
                )
    raise ProviderError(502, "provider_error", "The model ended without a complete response.")


@router.post("/chat", response_model=ChatResponse)
async def generate_chat(
    body: ChatRequest, settings: SettingsDep
) -> ChatResponse | StreamingResponse:
    """Generate from the supplied conversation snapshot using the configured provider."""
    events = select_provider(settings.llm).generate(body)
    if not body.stream:
        return await collect(events)
    return StreamingResponse(
        event_lines(events),
        media_type="application/x-ndjson",
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )
