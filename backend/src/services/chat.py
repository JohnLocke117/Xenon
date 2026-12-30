"""Manage personal chats and read one path through the conversation tree."""

import base64
from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field
from sqlalchemy import CTE, false, func, literal, or_, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session, aliased

from src.api.models.chat_model import (
    BranchSelection,
    ChatPage,
    ChatPatch,
    ChatView,
    MessagePage,
    MessageVersions,
    MessageView,
    RunView,
)
from src.db.models.chat import ACTIVE_STATUSES, BranchResume, Chat, GenerationRun, Message, Resource
from src.db.resource_id import format_resource_id, new_resource_id, parse_resource_id
from src.exceptions.base import AppException
from src.exceptions.exceptions import ConflictError, NotFoundError
from src.services.projects import owned_project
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
    project_id: UUID | None = None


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
        project_id=format_resource_id("proj", chat.project_id) if chat.project_id else None,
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


def create_chat(db: Session, user_id: str, title: str, project_id: UUID | None = None) -> ChatView:
    """Create the registry and domain rows in the same transaction."""
    lock_active_owner(db, user_id)
    if project_id is not None:
        owned_project(db, user_id, project_id)
    chat_id = new_resource_id()
    db.add(Resource(id=chat_id, owner_user_id=user_id, kind="chat"))
    db.flush()
    chat = Chat(id=chat_id, title=title, project_id=project_id)
    db.add(chat)
    db.flush()
    return chat_view(chat)


def list_chats(
    db: Session,
    user_id: str,
    archive: Literal["active", "archived", "all"],
    cursor: str | None,
    limit: int,
    project_id: UUID | None = None,
) -> ChatPage:
    """Page chats in descending activity order within a single owner scope."""
    query = (
        select(Chat)
        .join(Resource, Chat.id == Resource.id)
        .where(Resource.owner_user_id == user_id, Resource.kind == "chat")
        .order_by(Chat.last_activity_at.desc(), Chat.id.desc())
        .limit(limit + 1)
    )
    if project_id is not None:
        owned_project(db, user_id, project_id)
        query = query.where(Chat.project_id == project_id)
    if archive != "all":
        query = query.where(
            Chat.archived_at.is_(None) if archive == "active" else Chat.archived_at.is_not(None)
        )
    if cursor:
        anchor = decode_cursor(ChatCursor, cursor)
        if anchor.owner != user_id or anchor.archive != archive or anchor.project_id != project_id:
            raise InvalidCursor("Cursor does not match this chat list")
        query = query.where(tuple_(Chat.last_activity_at, Chat.id) < (anchor.activity, anchor.id))
    rows = list(db.scalars(query))
    page = rows[:limit]
    next_cursor = None
    if len(rows) > limit:
        last = page[-1]
        next_cursor = encode_cursor(
            ChatCursor(
                owner=user_id,
                archive=archive,
                activity=last.last_activity_at,
                id=last.id,
                project_id=project_id,
            )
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
    changing_project = "project_id" in body.model_fields_set
    if changing_project:
        lock_active_owner(db, user_id, exclusive=True)
    chat = owned_chat(db, user_id, chat_id, lock=True)
    if revision != f'"{chat.revision}"':
        raise StaleChat("Chat metadata has changed", extensions={"code": "stale_chat"})
    if body.title is not None:
        chat.title = body.title
    if body.archived is not None and body.archived != (chat.archived_at is not None):
        require_idle(db, chat.id)
        chat.archived_at = db.scalar(select(func.now())) if body.archived else None
    if changing_project:
        destination = parse_resource_id("proj", body.project_id) if body.project_id else None
        if destination is not None:
            owned_project(db, user_id, destination)
        chat.project_id = destination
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


def ancestor_nodes(chat_id: UUID, leaf_id: UUID, count: int | None = None, offset: int = 0) -> CTE:
    """Describe an ancestor path, optionally bounded for history and context reads."""
    path = (
        select(Message.id, Message.parent_message_id, literal(0).label("depth"))
        .where(Message.chat_id == chat_id, Message.id == leaf_id)
        .cte(recursive=True)
    )
    parent = aliased(Message)
    ancestors = (
        select(parent.id, parent.parent_message_id, path.c.depth + 1)
        .join(path, parent.id == path.c.parent_message_id)
        .where(parent.chat_id == chat_id)
    )
    if count is not None:
        ancestors = ancestors.where(path.c.depth < offset + count - 1)
    return path.union_all(ancestors)


def ancestor_path(db: Session, chat_id: UUID, leaf_id: UUID, count: int) -> list[Message]:
    """Read the newest ancestors for provider context."""
    path = ancestor_nodes(chat_id, leaf_id, count)
    query = select(Message).join(path, Message.id == path.c.id).order_by(path.c.depth)
    return list(db.scalars(query))


def path_contains(db: Session, chat_id: UUID, leaf_id: UUID, message_id: UUID) -> bool:
    """Check whether a message belongs to the given conversation path."""
    path = ancestor_nodes(chat_id, leaf_id)
    return db.scalar(select(path.c.id).where(path.c.id == message_id)) is not None


def require_selected_leaf(chat: Chat, expected: UUID | None) -> None:
    """Check that a write still applies to the path the caller was viewing."""
    if expected != chat.leaf_id:
        raise ChatConflict("stale_leaf", "The selected conversation has changed")


def extend_leaf(db: Session, chat: Chat, leaf_id: UUID) -> None:
    """Advance existing resume positions when a normal turn extends the current leaf."""
    if chat.leaf_id is not None:
        # Every version pointing at the old leaf also contains the appended turn.
        db.execute(
            update(BranchResume)
            .where(BranchResume.chat_id == chat.id, BranchResume.leaf_id == chat.leaf_id)
            .values(leaf_id=leaf_id)
        )
    chat.leaf_id = leaf_id
    chat.revision += 1


def move_leaf(db: Session, chat: Chat, leaf_id: UUID) -> None:
    """Select a leaf and remember both sides of any forks the user visited."""
    previous = chat.leaf_id
    if previous == leaf_id:
        return
    positions: dict[UUID, UUID] = {}
    sibling = aliased(Message)
    for end in (previous, leaf_id):
        if end is None:
            continue
        path = ancestor_nodes(chat.id, end)
        alternative = (
            select(sibling.id)
            .where(
                sibling.chat_id == chat.id,
                sibling.id != Message.id,
                sibling.role == Message.role,
                sibling.parent_message_id.is_not_distinct_from(Message.parent_message_id),
            )
            .exists()
        )
        versions = db.scalars(
            select(Message.id).join(path, path.c.id == Message.id).where(alternative)
        )
        positions.update(dict.fromkeys(versions, end))
    if positions:
        statement = insert(BranchResume)
        db.execute(
            statement.on_conflict_do_update(
                constraint="uq_branch_resume_version",
                set_={"leaf_id": statement.excluded.leaf_id, "updated_at": func.now()},
                where=BranchResume.leaf_id != statement.excluded.leaf_id,
            ),
            [
                {"id": new_resource_id(), "chat_id": chat.id, "version_id": version, "leaf_id": end}
                for version, end in positions.items()
            ],
        )
    chat.leaf_id = leaf_id
    chat.revision += 1


def newest_leaf(db: Session, chat_id: UUID, version_id: UUID) -> UUID:
    """Find a deterministic saved descendant when a version has no resume position."""
    descendants = select(Message.id).where(Message.id == version_id).cte(recursive=True)
    descendants = descendants.union_all(
        select(Message.id)
        .join(descendants, Message.parent_message_id == descendants.c.id)
        .where(Message.chat_id == chat_id)
    )
    child = aliased(Message)
    leaf = db.scalar(
        select(Message.id)
        .join(descendants, descendants.c.id == Message.id)
        .where(
            ~select(child.id)
            .where(child.chat_id == chat_id, child.parent_message_id == Message.id)
            .exists()
        )
        .order_by(Message.created_at.desc(), Message.id.desc())
        .limit(1)
    )
    if leaf is None:
        raise NotFoundError("Branch leaf not found")
    return leaf


def select_branch(db: Session, user_id: str, chat_id: UUID, body: BranchSelection) -> ChatView:
    """Switch versions under a chat lock and accept replays of the current selection."""
    chat = owned_chat(db, user_id, chat_id, lock=True)
    expected = parse_resource_id("msg", body.expected_leaf_id)
    version_id = parse_resource_id("msg", body.version_id)
    version = db.scalar(select(Message).where(Message.chat_id == chat_id, Message.id == version_id))
    if version is None:
        raise NotFoundError("Message version not found")
    if chat.leaf_id is None:
        require_selected_leaf(chat, expected)
        raise ChatConflict("version_off_path", "The message has no version on the selected path")

    path = ancestor_nodes(chat_id, chat.leaf_id)
    current_version = db.scalar(
        select(Message.id)
        .join(path, path.c.id == Message.id)
        .where(Message.role == version.role, Message.parent_message_id == version.parent_message_id)
    )
    if current_version == version_id:
        return chat_view(chat)
    require_selected_leaf(chat, expected)
    require_idle(db, chat_id)
    if current_version is None:
        raise ChatConflict("version_off_path", "The message has no version on the selected path")

    resume = db.scalar(
        select(BranchResume.leaf_id).where(
            BranchResume.chat_id == chat_id, BranchResume.version_id == version_id
        )
    )
    leaf = (
        resume
        if resume and path_contains(db, chat_id, resume, version_id)
        else newest_leaf(db, chat_id, version_id)
    )
    move_leaf(db, chat, leaf)
    db.flush()
    return chat_view(chat)


def message_versions(
    db: Session, chat_id: UUID, messages: list[Message]
) -> dict[UUID, MessageVersions]:
    """Fetch version controls for a page without returning sibling message content."""
    parents = {msg.parent_message_id for msg in messages}
    roots = Message.parent_message_id.is_(None) if None in parents else false()
    partition = (Message.parent_message_id, Message.role)
    order = (Message.created_at, Message.id)
    ranked = (
        select(
            Message.id,
            func.row_number().over(partition_by=partition, order_by=order).label("number"),
            func.count().over(partition_by=partition).label("total"),
            func.lag(Message.id).over(partition_by=partition, order_by=order).label("previous_id"),
            func.lead(Message.id).over(partition_by=partition, order_by=order).label("next_id"),
        )
        .where(
            Message.chat_id == chat_id, or_(Message.parent_message_id.in_(parents - {None}), roots)
        )
        .subquery()
    )
    rows = db.execute(
        select(ranked).where(ranked.c.id.in_([msg.id for msg in messages]), ranked.c.total > 1)
    )
    return {
        row.id: MessageVersions(
            number=row.number,
            total=row.total,
            previous_id=format_resource_id("msg", row.previous_id) if row.previous_id else None,
            next_id=format_resource_id("msg", row.next_id) if row.next_id else None,
        )
        for row in rows
    }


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
    return history_window(db, chat.id, leaf_id, offset, limit)


def history_window(
    db: Session, chat_id: UUID, leaf_id: UUID | None, offset: int, limit: int
) -> MessagePage:
    """Read a bounded section of the path with cursors in both directions."""
    if leaf_id is None:
        return MessagePage(leaf_id=None, items=[])
    path = ancestor_nodes(chat_id, leaf_id, limit + 1, offset)
    rows = db.execute(
        select(Message, GenerationRun)
        .join(path, Message.id == path.c.id)
        .outerjoin(GenerationRun, GenerationRun.output_message_id == Message.id)
        .where(path.c.depth >= offset)
        .order_by(path.c.depth)
    ).all()
    if not rows:
        raise NotFoundError("Conversation leaf not found")
    page = rows[:limit]
    versions = message_versions(db, chat_id, [msg for msg, _ in page])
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
                "versions": versions.get(msg.id),
            }
        )
        for msg, run in reversed(page)
    ]
    next_cursor = (
        encode_cursor(HistoryCursor(chat_id=chat_id, leaf_id=leaf_id, offset=offset + limit))
        if len(rows) > limit
        else None
    )
    newer_cursor = (
        encode_cursor(
            HistoryCursor(chat_id=chat_id, leaf_id=leaf_id, offset=max(0, offset - limit))
        )
        if offset
        else None
    )
    return MessagePage(
        leaf_id=format_resource_id("msg", leaf_id),
        items=items,
        next_cursor=next_cursor,
        newer_cursor=newer_cursor,
    )
