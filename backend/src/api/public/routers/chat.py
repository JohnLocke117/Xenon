"""Expose authenticated personal conversations and generation streams."""

from collections.abc import AsyncGenerator
from typing import Annotated, Literal
from uuid import UUID

from anyio import CancelScope
from fastapi import APIRouter, Depends, Header, Query, Response
from fastapi.responses import StreamingResponse
from pydantic import AfterValidator
from sqlalchemy.orm import Session
from starlette.types import Send

from src.api.deps import SettingsDep
from src.api.models.chat_model import (
    BranchSelection,
    ChatCreate,
    ChatPage,
    ChatPatch,
    ChatView,
    MessageId,
    MessagePage,
    ProjectId,
    RunSubmission,
    RunView,
    SearchPage,
    SearchPreview,
    SearchSelection,
    validate_storable_text,
)
from src.api.public.deps import BearerToken, get_principal
from src.auth.principal import Principal
from src.config.chat_search import (
    SEARCH_MAX_PAGE_SIZE,
    SEARCH_PAGE_SIZE,
    SEARCH_PREVIEW_MAX_PAGE_SIZE,
    SEARCH_PREVIEW_PAGE_SIZE,
    SEARCH_QUERY_CHARS,
)
from src.db.resource_id import parse_resource_id
from src.db.session import get_db
from src.exceptions.base import AppException
from src.exceptions.exceptions import NotFoundError
from src.services import chat as chats
from src.services.chat_runs import admit_turn, owned_run, request_cancellation
from src.services.chat_search import continue_hit, preview_hit, search_budget, search_chats
from src.services.generation import stream_run

router = APIRouter(prefix="/api/v1/chats", tags=["chats"])
# FastAPI supports function scope and closes this session before streaming starts.
type ChatSession = Annotated[Session, Depends(get_db, scope="function")]  # NOSONAR
type PageSize = Annotated[int, Query(ge=1, le=100)]
type Cursor = Annotated[str | None, Query(max_length=1024)]


def authenticate_chat(token: BearerToken, db: ChatSession) -> Principal:
    """Resolve the principal without retaining a session during streaming."""
    return get_principal(token, db)


type ChatPrincipal = Annotated[Principal, Depends(authenticate_chat)]


class GenerationResponse(StreamingResponse):
    """Close generation even when the client disconnects during a socket send."""

    def __init__(self, events: AsyncGenerator[str]) -> None:
        """Send SSE without buffering or caching."""
        self.events = events
        super().__init__(
            events,
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    async def stream_response(self, send: Send) -> None:
        """Close the stream under a shield so partial content can be finalized."""
        try:
            await super().stream_response(send)
        finally:
            with CancelScope(shield=True):
                await self.events.aclose()


class ChatPreconditionRequired(AppException):
    """Require a chat revision for optimistic metadata writes."""

    status_code = 428
    title = "Precondition Required"


def chat_key(chat_id: str) -> UUID:
    """Resolve a canonical chat ID or return a resource-shaped error."""
    try:
        return parse_resource_id("chat", chat_id)
    except ValueError as exc:
        raise NotFoundError("Chat not found") from exc


def run_key(run_id: str) -> UUID:
    """Resolve a canonical run ID or return a resource-shaped error."""
    try:
        return parse_resource_id("run", run_id)
    except ValueError as exc:
        raise NotFoundError("Generation run not found") from exc


def chat_headers(response: Response, result: ChatView) -> ChatView:
    """Attach metadata validators and prevent authenticated response caching."""
    response.headers["ETag"] = f'"{result.revision}"'
    response.headers["Cache-Control"] = "no-store"
    return result


@router.post("", status_code=201)
def create_chat(
    body: ChatCreate, response: Response, principal: ChatPrincipal, db: ChatSession
) -> ChatView:
    """Create an owned chat and return its metadata."""
    result = chats.create_chat(
        db,
        principal.user_id,
        body.title,
        parse_resource_id("proj", body.project_id) if body.project_id else None,
    )
    db.commit()
    response.headers["Location"] = f"/api/v1/chats/{result.id}"
    return chat_headers(response, result)


@router.get("")
def list_chats(
    response: Response,
    principal: ChatPrincipal,
    db: ChatSession,
    archive: Literal["active", "archived", "all"] = "active",
    cursor: Cursor = None,
    limit: PageSize = 30,
    project_id: ProjectId | None = None,
) -> ChatPage:
    """List chats owned by the current principal."""
    response.headers["Cache-Control"] = "no-store"
    return chats.list_chats(
        db,
        principal.user_id,
        archive,
        cursor,
        limit,
        parse_resource_id("proj", project_id) if project_id else None,
    )


@router.get("/search")
def search(
    response: Response,
    principal: ChatPrincipal,
    db: ChatSession,
    q: Annotated[str, Query(max_length=SEARCH_QUERY_CHARS), AfterValidator(validate_storable_text)],
    cursor: Cursor = None,
    include_archived: bool = False,
    archive: Literal["active", "archived", "all"] | None = None,
    prefix: bool = False,
    limit: Annotated[int, Query(ge=1, le=SEARCH_MAX_PAGE_SIZE)] = SEARCH_PAGE_SIZE,
) -> SearchPage:
    """Find matching titles and messages within owned chats."""
    response.headers["Cache-Control"] = "no-store"
    with search_budget(db):
        scope = archive or ("all" if include_archived else "active")
        return search_chats(db, principal.user_id, q, scope, cursor, limit, prefix=prefix)


@router.get("/{chat_id}/search-preview")
def search_preview(
    chat_id: str,
    message_id: MessageId,
    principal: ChatPrincipal,
    db: ChatSession,
    response: Response,
    cursor: Cursor = None,
    limit: Annotated[int, Query(ge=1, le=SEARCH_PREVIEW_MAX_PAGE_SIZE)] = SEARCH_PREVIEW_PAGE_SIZE,
) -> SearchPreview:
    """Open the saved path around a matching message."""
    response.headers["Cache-Control"] = "no-store"
    with search_budget(db):
        chat = chats.owned_chat(db, principal.user_id, chat_key(chat_id))
        return preview_hit(db, chat, parse_resource_id("msg", message_id), limit, cursor)


@router.put("/{chat_id}/search-preview")
def continue_search_preview(
    chat_id: str,
    body: SearchSelection,
    response: Response,
    principal: ChatPrincipal,
    db: ChatSession,
) -> ChatView:
    """Make an explicitly chosen preview the chat's active path."""
    with search_budget(db):
        result = continue_hit(db, principal.user_id, chat_key(chat_id), body)
        db.commit()
    return chat_headers(response, result)


@router.get("/{chat_id}")
def get_chat(
    chat_id: str, response: Response, principal: ChatPrincipal, db: ChatSession
) -> ChatView:
    """Read the selected conversation leaf and metadata."""
    return chat_headers(
        response, chats.chat_view(chats.owned_chat(db, principal.user_id, chat_key(chat_id)))
    )


@router.patch("/{chat_id}")
def patch_chat(
    chat_id: str,
    body: ChatPatch,
    response: Response,
    principal: ChatPrincipal,
    db: ChatSession,
    if_match: Annotated[str | None, Header(max_length=32)] = None,
) -> ChatView:
    """Rename or archive against the current revision."""
    if if_match is None:
        raise ChatPreconditionRequired("Supply the current chat revision in If-Match")
    result = chats.patch_chat(db, principal.user_id, chat_key(chat_id), if_match, body)
    db.commit()
    return chat_headers(response, result)


@router.delete("/{chat_id}", status_code=204)
def delete_chat(chat_id: str, principal: ChatPrincipal, db: ChatSession) -> Response:
    """Hard-delete an idle personal chat."""
    chats.delete_chat(db, principal.user_id, chat_key(chat_id))
    db.commit()
    return Response(status_code=204, headers={"Cache-Control": "no-store"})


@router.put("/{chat_id}/selection")
def select_branch(
    chat_id: str,
    body: BranchSelection,
    response: Response,
    principal: ChatPrincipal,
    db: ChatSession,
) -> ChatView:
    """Return to the saved continuation of the selected message version."""
    result = chats.select_branch(db, principal.user_id, chat_key(chat_id), body)
    db.commit()
    return chat_headers(response, result)


@router.get("/{chat_id}/messages")
def get_messages(
    chat_id: str,
    response: Response,
    principal: ChatPrincipal,
    db: ChatSession,
    leaf_id: MessageId | None = None,
    cursor: Cursor = None,
    limit: PageSize = 50,
) -> MessagePage:
    """Read a page of saved conversation history."""
    chat = chats.owned_chat(db, principal.user_id, chat_key(chat_id))
    response.headers["Cache-Control"] = "no-store"
    return chats.history(db, chat, leaf_id, cursor, limit)


@router.post(
    "/{chat_id}/runs",
    response_model=RunView,
    responses={200: {"content": {"text/event-stream": {"schema": {"type": "string"}}}}},
)
def create_run(
    chat_id: str,
    body: RunSubmission,
    response: Response,
    principal: ChatPrincipal,
    settings: SettingsDep,
    db: ChatSession,
    idempotency_key: Annotated[str, Header(pattern=r"^[a-zA-Z0-9_.:-]{1,200}$")],
) -> RunView | GenerationResponse:
    """Persist a turn, then stream it or return its previously accepted run."""
    run, configuration = admit_turn(
        db, principal.user_id, chat_key(chat_id), body, idempotency_key, settings
    )
    db.commit()
    if configuration is not None:
        return GenerationResponse(stream_run(run, settings.llm, configuration))
    response.headers["Cache-Control"] = "no-store"
    return run


@router.get("/{chat_id}/runs/{run_id}")
def get_run(
    chat_id: str, run_id: str, response: Response, principal: ChatPrincipal, db: ChatSession
) -> RunView:
    """Read durable run state within the caller's conversation."""
    chat = chats.owned_chat(db, principal.user_id, chat_key(chat_id))
    response.headers["Cache-Control"] = "no-store"
    return RunView.from_row(owned_run(db, chat.id, run_key(run_id)))


@router.put("/{chat_id}/runs/{run_id}/cancellation")
def cancel_run(
    chat_id: str, run_id: str, response: Response, principal: ChatPrincipal, db: ChatSession
) -> RunView:
    """Record an idempotent cancellation request for an owned run."""
    chat = chats.owned_chat(db, principal.user_id, chat_key(chat_id))
    result = request_cancellation(db, chat.id, run_key(run_id))
    db.commit()
    response.headers["Cache-Control"] = "no-store"
    return result
