"""Search owned chats and resolve read-only previews of saved paths."""

from collections.abc import Iterator
from contextlib import contextmanager
from hashlib import sha256
from threading import BoundedSemaphore
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, FiniteFloat
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.orm import Session

from src.api.models.chat_model import (
    ChatView,
    SearchHit,
    SearchPage,
    SearchPreview,
    SearchSelection,
)
from src.config.chat_search import (
    SEARCH_CONCURRENT_REQUESTS,
    SEARCH_LOCK_TIMEOUT_MS,
    SEARCH_MAX_CANDIDATES,
    SEARCH_MAX_TERMS,
    SEARCH_SNIPPET_CHARS,
    SEARCH_STATEMENT_TIMEOUT_MS,
    SEARCH_WORK_MEM_KB,
)
from src.db.models.chat import BranchResume, Chat, Message
from src.db.resource_id import format_resource_id, parse_resource_id
from src.exceptions.base import AppException
from src.exceptions.exceptions import NotFoundError
from src.services.chat import (
    ChatConflict,
    HistoryCursor,
    InvalidCursor,
    ancestor_nodes,
    chat_view,
    decode_cursor,
    encode_cursor,
    history_window,
    move_leaf,
    owned_chat,
    path_contains,
    require_idle,
    require_selected_leaf,
)


class SearchTooBroad(AppException):
    """Ask the caller to narrow a search that exceeds the ranking budget."""

    status_code = 422
    title = "Search query is too broad"


class SearchBusy(AppException):
    """Reject a search when all search slots are occupied."""

    status_code = 429
    title = "Search is busy"


class SearchTimeout(AppException):
    """Report a database operation that exceeded its search budget."""

    status_code = 503
    title = "Search timed out"


search_slots = BoundedSemaphore(SEARCH_CONCURRENT_REQUESTS)


@contextmanager
def search_budget(db: Session) -> Iterator[None]:
    """Limit concurrent search work and scope PostgreSQL budgets to the transaction."""
    if not search_slots.acquire(blocking=False):
        raise SearchBusy("Try again in a moment.", extensions={"code": "search_busy"})
    try:
        db.execute(
            text(
                "SELECT set_config('statement_timeout', :timeout, true), "
                "set_config('lock_timeout', :lock_timeout, true), "
                "set_config('work_mem', :work_mem, true)"
            ),
            {
                "timeout": f"{SEARCH_STATEMENT_TIMEOUT_MS}ms",
                "lock_timeout": f"{SEARCH_LOCK_TIMEOUT_MS}ms",
                "work_mem": f"{SEARCH_WORK_MEM_KB}kB",
            },
        )
        yield
    except DBAPIError as exc:
        if getattr(exc.orig, "pgcode", None) not in ("57014", "55P03"):
            raise
        db.rollback()
        raise SearchTimeout(
            "Try a more specific search or try again in a moment.",
            extensions={"code": "search_timeout"},
        ) from exc
    finally:
        search_slots.release()


# Serialize normalized lexemes before adding operators so input remains plain text.
SEARCH_TERMS = text("""
SELECT numnode(plain.terms), CASE WHEN :prefix THEN (
    SELECT string_agg(CAST(array_to_tsvector(ARRAY[lexeme]) AS text) || ':*', ' & ')
      FROM unnest(tsvector_to_array(to_tsvector('simple', :query))) AS words(lexeme)
) ELSE CAST(plain.terms AS text) END
  FROM (SELECT plainto_tsquery('simple', :query) AS terms) AS plain
""")


# Check a bounded set of matches before ranking. Broad queries return no partial ranking.
# Match the indexed expressions in the migration and compute snippets only for the page.
SEARCH = text("""
WITH query AS MATERIALIZED (
    SELECT CAST(:terms AS tsquery) AS terms
), owned AS NOT MATERIALIZED (
    SELECT chat.id, chat.title, chat.archived_at
      FROM chat JOIN resource ON resource.id = chat.id
     WHERE resource.kind = 'chat' AND resource.owner_user_id = :owner
       AND (:include_archived OR chat.archived_at IS NULL)
       AND (NOT :archived_only OR chat.archived_at IS NOT NULL)
), hits AS MATERIALIZED (
    SELECT id AS chat_id, id AS hit_id, false AS message_hit
      FROM owned
     WHERE to_tsvector('simple', title) @@ (SELECT terms FROM query)
    UNION ALL
    SELECT owned.id, message.id, true
      FROM message JOIN owned ON owned.id = message.chat_id
     WHERE jsonb_to_tsvector(
               'simple', jsonb_path_query_array(message.content, '$[*].text'), '["string"]'
           ) @@ (SELECT terms FROM query)
    LIMIT :probe_limit
), budget AS MATERIALIZED (
    SELECT count(*) > :candidate_limit AS exceeded FROM hits
), ranked AS (
    SELECT hits.*, chat.title, chat.archived_at,
           ts_rank(
               CASE WHEN message_hit THEN jsonb_to_tsvector(
                   'simple', jsonb_path_query_array(message.content, '$[*].text'), '["string"]'
               ) ELSE to_tsvector('simple', chat.title) END,
               (SELECT terms FROM query)
           ) AS score
      FROM budget JOIN hits ON NOT budget.exceeded
      JOIN chat ON chat.id = hits.chat_id
      LEFT JOIN message ON message_hit AND message.id = hit_id
), page AS MATERIALIZED (
    SELECT * FROM ranked
     WHERE CAST(:score AS real) IS NULL OR (score, message_hit, hit_id) <
           (CAST(:score AS real), CAST(:message_hit AS boolean), CAST(:hit_id AS uuid))
     ORDER BY score DESC, message_hit DESC, hit_id DESC
     LIMIT :limit
)
SELECT page.*, budget.exceeded,
       CASE WHEN message_hit THEN
         left(ts_headline('simple',
           (SELECT string_agg(part->>'text', ' ' ORDER BY part_order)
              FROM jsonb_array_elements(message.content) WITH ORDINALITY parts(part, part_order)),
           (SELECT terms FROM query), 'MinWords=8, MaxWords=24, MaxFragments=1'
         ), :snippet_chars)
       ELSE page.title END AS snippet
  FROM budget LEFT JOIN page ON NOT budget.exceeded
  LEFT JOIN message ON message_hit AND message.id = hit_id
 ORDER BY score DESC, message_hit DESC, hit_id DESC
""")


class SearchCursor(BaseModel):
    """Resume the relevance order for one owned search."""

    owner: str
    query_digest: str
    archived: bool
    archived_only: bool = False
    prefix: bool = False
    score: FiniteFloat
    message_hit: bool
    hit_id: UUID


def search_chats(
    db: Session,
    owner: str,
    query: str,
    archive: Literal["active", "archived", "all"],
    cursor: str | None,
    limit: int,
    *,
    prefix: bool = False,
) -> SearchPage:
    """Find title and message hits within the owner's requested archive scope."""
    query = query.strip()
    if not query:
        return SearchPage(items=[])
    digest = sha256(query.encode()).hexdigest()
    include_archived = archive != "active"
    archived_only = archive == "archived"
    anchor = decode_cursor(SearchCursor, cursor) if cursor else None
    if anchor and (
        anchor.owner,
        anchor.query_digest,
        anchor.archived,
        anchor.archived_only,
        anchor.prefix,
    ) != (owner, digest, include_archived, archived_only, prefix):
        raise InvalidCursor("Cursor does not match this search")
    term_nodes, terms = db.execute(SEARCH_TERMS, {"query": query, "prefix": prefix}).one()
    if not term_nodes:
        return SearchPage(items=[])
    if term_nodes > 2 * SEARCH_MAX_TERMS - 1:
        raise SearchTooBroad(
            f"Search with at most {SEARCH_MAX_TERMS} terms.",
            extensions={"code": "search_term_limit"},
        )
    rows = db.execute(
        SEARCH,
        {
            "owner": owner,
            "terms": terms,
            "include_archived": include_archived,
            "archived_only": archived_only,
            "limit": limit + 1,
            "candidate_limit": SEARCH_MAX_CANDIDATES,
            "probe_limit": SEARCH_MAX_CANDIDATES + 1,
            "snippet_chars": SEARCH_SNIPPET_CHARS,
            "score": anchor.score if anchor else None,
            "message_hit": anchor.message_hit if anchor else False,
            "hit_id": anchor.hit_id if anchor else None,
        },
    ).all()
    if rows[0].exceeded:
        raise SearchTooBroad(
            "Too many matches. Add a more specific search term.",
            extensions={"code": "search_too_broad"},
        )
    page = [row for row in rows[:limit] if row.hit_id is not None]
    next_cursor = None
    if len(rows) > limit:
        last = page[-1]
        next_cursor = encode_cursor(
            SearchCursor(
                owner=owner,
                query_digest=digest,
                archived=include_archived,
                archived_only=archived_only,
                prefix=prefix,
                score=last.score,
                message_hit=last.message_hit,
                hit_id=last.hit_id,
            )
        )
    return SearchPage(
        items=[
            SearchHit(
                chat_id=format_resource_id("chat", row.chat_id),
                message_id=format_resource_id("msg", row.hit_id) if row.message_hit else None,
                title=row.title,
                snippet=row.snippet.replace("<b>", "").replace("</b>", ""),
                archived=row.archived_at is not None,
            )
            for row in page
        ],
        next_cursor=next_cursor,
    )


def resolve_hit_leaf(db: Session, chat: Chat, match: UUID) -> UUID:
    """Prefer the current path, a saved continuation, then the newest descendant."""
    if db.scalar(select(Message.id).where(Message.id == match, Message.chat_id == chat.id)) is None:
        raise NotFoundError("Matching message no longer exists")
    if chat.leaf_id and path_contains(db, chat.id, chat.leaf_id, match):
        return chat.leaf_id

    # Find an eligible saved continuation in one query instead of walking each saved leaf.
    descendants = select(Message.id).where(Message.id == match).cte(recursive=True)
    descendants = descendants.union_all(
        select(Message.id)
        .join(descendants, Message.parent_message_id == descendants.c.id)
        .where(Message.chat_id == chat.id)
    )
    path = ancestor_nodes(chat.id, match)
    preferred = (
        select(BranchResume.leaf_id, path.c.depth)
        .join(path, path.c.id == BranchResume.version_id)
        .where(BranchResume.chat_id == chat.id)
        .subquery()
    )
    leaf = db.scalar(
        select(Message.id)
        .join(descendants, descendants.c.id == Message.id)
        .outerjoin(preferred, preferred.c.leaf_id == Message.id)
        .where(
            ~select(Message.parent_message_id)
            .where(Message.chat_id == chat.id, Message.parent_message_id == descendants.c.id)
            .correlate(descendants)
            .exists()
        )
        .order_by(
            preferred.c.depth.asc().nulls_last(), Message.created_at.desc(), Message.id.desc()
        )
        .limit(1)
    )
    if leaf is None:
        raise NotFoundError("Matching path no longer exists")
    return leaf


def preview_hit(
    db: Session, chat: Chat, match: UUID, limit: int, cursor: str | None = None
) -> SearchPreview:
    """Open the matching page or a neighboring page without changing the chat."""
    offset = 0
    if cursor:
        anchor = decode_cursor(HistoryCursor, cursor)
        if anchor.chat_id != chat.id or not path_contains(db, chat.id, anchor.leaf_id, match):
            raise InvalidCursor("Cursor does not match this preview")
        leaf, offset = anchor.leaf_id, anchor.offset
    else:
        leaf = resolve_hit_leaf(db, chat, match)
        path = ancestor_nodes(chat.id, leaf)
        depth = db.scalar(select(path.c.depth).where(path.c.id == match))
        if depth is None:
            raise NotFoundError("Matching message no longer exists")
        offset = depth // limit * limit
    return SearchPreview(
        chat=chat_view(chat), history=history_window(db, chat.id, leaf, offset, limit)
    )


def continue_hit(db: Session, owner: str, chat_id: UUID, body: SearchSelection) -> ChatView:
    """Select the previewed continuation under the normal chat write rules."""
    chat = owned_chat(db, owner, chat_id, lock=True)
    leaf = parse_resource_id("msg", body.leaf_id)
    match = parse_resource_id("msg", body.match_id)
    if not path_contains(db, chat_id, leaf, match):
        raise NotFoundError("Matching path no longer exists")
    require_idle(db, chat_id)
    if leaf != chat.leaf_id:
        expected = (
            parse_resource_id("msg", body.expected_leaf_id) if body.expected_leaf_id else None
        )
        require_selected_leaf(chat, expected)
        if (
            db.scalar(
                select(Message.id)
                .where(Message.chat_id == chat_id, Message.parent_message_id == leaf)
                .limit(1)
            )
            is not None
        ):
            raise ChatConflict("stale_preview", "This branch has new messages. Reopen the result.")
        move_leaf(db, chat, leaf)
        db.flush()
    return chat_view(chat)
