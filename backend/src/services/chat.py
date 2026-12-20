"""Manage personal chats and read one path through the conversation tree."""

import base64
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import CTE, func, literal, select, tuple_
from sqlalchemy.orm import Session, aliased

from src.api.models.chat_model import (
    ChatPage,
    ChatPatch,
    ChatView,
    MessagePage,
    MessageView,
    RunView,
)
from src.db.models.chat import ACTIVE_STATUSES, Chat, GenerationRun, Message, Resource
from src.db.resource_id import format_resource_id, new_resource_id, parse_resource_id
from src.exceptions.base import AppException
from src.exceptions.exceptions import ConflictError, NotFoundError
from src.services.resources import lock_active_owner


class ChatConflict(ConflictError):
    """Explain which chat invariant prevented a write."""

    def __init__(self, code: str, detail: str) -> None:
        """Make the conflict actionable to API callers."""
        super().__init__(detail, extensions={"code": code})


class StaleChat(AppException):
    """Report a stale metadata precondition."""

    status_code = 412
    title = "Precondition Failed"


class InvalidCursor(AppException):
    """Report a malformed or mismatched cursor."""

    status_code = 400
    title = "Invalid Cursor"


class ChatCursor(BaseModel):
    """Anchor the next page to an activity timestamp and chat ID."""

    owner: str
    archive: Literal["active", "archived", "all"]
    activity: datetime
    id: UUID


class HistoryCursor(BaseModel):
    """Anchor a history page to a fixed leaf."""

    chat_id: UUID
    leaf_id: UUID
    offset: int = Field(ge=0, le=2_147_483_000)


def encode_cursor(cursor: BaseModel) -> str:
    """Encode pagination state as a URL-safe value."""
    return base64.urlsafe_b64encode(cursor.model_dump_json().encode()).decode().rstrip("=")


def decode_cursor[T: BaseModel](model: type[T], cursor: str) -> T:
    """Validate opaque pagination state before using it in a query."""
    try:
        data = base64.b64decode(cursor + "=" * (-len(cursor) % 4), altchars=b"-_", validate=True)
        return model.model_validate_json(data)
    except ValueError as exc:
        raise InvalidCursor("Invalid pagination cursor") from exc


def chat_view(chat: Chat) -> ChatView:
    """Map stored metadata to the public chat contract."""
    return ChatView(
        id=format_resource_id("chat", chat.id),
        title=chat.title,
        leaf_id=format_resource_id("msg", chat.leaf_id) if chat.leaf_id else None,
        archived_at=chat.archived_at,
        created_at=chat.created_at,
        updated_at=chat.updated_at,
        last_activity_at=chat.last_activity_at,
        revision=chat.revision,
    )


def owned_chat(db: Session, user_id: str, chat_id: UUID, *, lock: bool = False) -> Chat:
    """Load a chat within its registered owner scope."""
    query = (
        select(Chat)
        .join(Resource, Chat.id == Resource.id)
        .where(Chat.id == chat_id, Resource.owner_user_id == user_id, Resource.kind == "chat")
    )
    chat = db.scalar(query.with_for_update(of=Chat) if lock else query)
    if chat is None:
        raise NotFoundError("Chat not found")
    return chat


def create_chat(db: Session, user_id: str, title: str) -> ChatView:
    """Create the registry and domain rows in the same transaction."""
    lock_active_owner(db, user_id)
    chat_id = new_resource_id()
    db.add(Resource(id=chat_id, owner_user_id=user_id, kind="chat"))
    db.flush()
    chat = Chat(id=chat_id, title=title)
    db.add(chat)
    db.flush()
    return chat_view(chat)


def list_chats(
    db: Session,
    user_id: str,
    archive: Literal["active", "archived", "all"],
    cursor: str | None,
    limit: int,
) -> ChatPage:
    """Page chats in descending activity order within a single owner scope."""
    query = (
        select(Chat)
        .join(Resource, Chat.id == Resource.id)
        .where(Resource.owner_user_id == user_id, Resource.kind == "chat")
        .order_by(Chat.last_activity_at.desc(), Chat.id.desc())
        .limit(limit + 1)
    )
    if archive != "all":
        query = query.where(
            Chat.archived_at.is_(None) if archive == "active" else Chat.archived_at.is_not(None)
        )
    if cursor:
        anchor = decode_cursor(ChatCursor, cursor)
        if anchor.owner != user_id or anchor.archive != archive:
            raise InvalidCursor("Cursor does not match this chat list")
        query = query.where(tuple_(Chat.last_activity_at, Chat.id) < (anchor.activity, anchor.id))
    rows = list(db.scalars(query))
    page = rows[:limit]
    next_cursor = None
    if len(rows) > limit:
        last = page[-1]
        next_cursor = encode_cursor(
            ChatCursor(owner=user_id, archive=archive, activity=last.last_activity_at, id=last.id)
        )
    return ChatPage(items=[chat_view(item) for item in page], next_cursor=next_cursor)


def require_idle(db: Session, chat_id: UUID) -> None:
    """Require an idle chat while its row is locked by the caller."""
    if db.scalar(
        select(GenerationRun.id).where(
            GenerationRun.chat_id == chat_id, GenerationRun.status.in_(ACTIVE_STATUSES)
        )
    ):
        raise ChatConflict("generation_active", "A generation is active in this chat")


def patch_chat(
    db: Session, user_id: str, chat_id: UUID, revision: str, body: ChatPatch
) -> ChatView:
    """Apply a metadata update against the caller's revision."""
    chat = owned_chat(db, user_id, chat_id, lock=True)
    if revision != f'"{chat.revision}"':
        raise StaleChat("Chat metadata has changed", extensions={"code": "stale_chat"})
    if body.title is not None:
        chat.title = body.title
    if body.archived is not None and body.archived != (chat.archived_at is not None):
        require_idle(db, chat.id)
        chat.archived_at = db.scalar(select(func.now())) if body.archived else None
    chat.revision += 1
    db.flush()
    return chat_view(chat)


def delete_chat(db: Session, user_id: str, chat_id: UUID) -> None:
    """Hard-delete the owned resource and its dependent rows."""
    lock_active_owner(db, user_id)
    chat = owned_chat(db, user_id, chat_id, lock=True)
    require_idle(db, chat.id)
    resource = db.get_one(Resource, chat.id)
    db.delete(resource)
    db.flush()


def ancestor_nodes(chat_id: UUID, leaf_id: UUID, count: int, offset: int = 0) -> CTE:
    """Describe the selected path with a bound on recursion."""
    path = (
        select(Message.id, Message.parent_message_id, literal(0).label("depth"))
        .where(Message.chat_id == chat_id, Message.id == leaf_id)
        .cte(recursive=True)
    )
    parent = aliased(Message)
    return path.union_all(
        select(parent.id, parent.parent_message_id, path.c.depth + 1)
        .join(path, parent.id == path.c.parent_message_id)
        .where(parent.chat_id == chat_id, path.c.depth < offset + count - 1)
    )


def ancestor_path(db: Session, chat_id: UUID, leaf_id: UUID, count: int) -> list[Message]:
    """Read the newest ancestors for provider context."""
    path = ancestor_nodes(chat_id, leaf_id, count)
    query = select(Message).join(path, Message.id == path.c.id).order_by(path.c.depth)
    return list(db.scalars(query))


def history(
    db: Session,
    chat: Chat,
    requested_leaf: str | None,
    cursor: str | None,
    limit: int,
) -> MessagePage:
    """Return messages in chronological order, keeping pagination on the original path."""
    leaf_id = parse_resource_id("msg", requested_leaf) if requested_leaf else chat.leaf_id
    offset = 0
    if cursor:
        anchor = decode_cursor(HistoryCursor, cursor)
        if anchor.chat_id != chat.id or (requested_leaf and anchor.leaf_id != leaf_id):
            raise InvalidCursor("Cursor does not match this conversation path")
        leaf_id, offset = anchor.leaf_id, anchor.offset
    if leaf_id is None:
        return MessagePage(leaf_id=None, items=[])
    path = ancestor_nodes(chat.id, leaf_id, limit + 1, offset)
    rows = db.execute(
        select(Message, GenerationRun)
        .join(path, Message.id == path.c.id)
        .outerjoin(GenerationRun, GenerationRun.output_message_id == Message.id)
        .where(path.c.depth >= offset)
        .order_by(path.c.depth)
    ).all()
    if not rows:
        raise NotFoundError("Conversation leaf not found")
    items = [
        MessageView.model_validate(
            {
                "id": format_resource_id("msg", msg.id),
                "parent_message_id": (
                    format_resource_id("msg", msg.parent_message_id)
                    if msg.parent_message_id
                    else None
                ),
                "role": msg.role,
                "content": msg.content,
                "created_at": msg.created_at,
                "run": RunView.from_row(run) if run is not None else None,
            }
        )
        for msg, run in reversed(rows[:limit])
    ]
    next_cursor = (
        encode_cursor(HistoryCursor(chat_id=chat.id, leaf_id=leaf_id, offset=offset + limit))
        if len(rows) > limit
        else None
    )
    return MessagePage(
        leaf_id=format_resource_id("msg", leaf_id), items=items, next_cursor=next_cursor
    )
