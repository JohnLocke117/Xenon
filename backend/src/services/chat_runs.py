"""Commit turns and enforce durable generation state transitions."""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from src.api.models.chat_model import RunCreate, RunView
from src.config.llm import CONTEXT_MESSAGE_LIMIT, CONTEXT_SCAN_LIMIT, MAX_MESSAGE_CHARS, LLMSettings
from src.db.models.chat import ACTIVE_STATUSES, Chat, GenerationRun, Message, RunStatus
from src.db.resource_id import format_resource_id, new_resource_id, parse_resource_id
from src.db.session import SessionLocal
from src.exceptions.exceptions import NotFoundError
from src.exceptions.problem_detail import ProblemDetail
from src.llm.provider import ChatRequest, Done
from src.llm.provider import Message as ProviderMessage
from src.llm.service import ProviderConfiguration, snapshot_provider
from src.services.chat import ChatConflict, ancestor_path, owned_chat, require_idle
from src.services.resources import lock_active_owner


@dataclass(frozen=True)
class PreparedRun:
    """Load the input and provider settings before yielding control to the provider."""

    request: ChatRequest
    configuration: ProviderConfiguration


def admit_turn(
    db: Session,
    user_id: str,
    chat_id: UUID,
    body: RunCreate,
    key: str,
    settings: LLMSettings,
) -> tuple[RunView, bool]:
    """Persist a new turn or recover the original run for the same submission."""
    lock_active_owner(db, user_id)
    chat = owned_chat(db, user_id, chat_id, lock=True)
    fingerprint = sha256(body.model_dump_json().encode()).hexdigest()
    existing = db.scalar(
        select(GenerationRun).where(
            GenerationRun.chat_id == chat.id, GenerationRun.idempotency_key == key
        )
    )
    if existing is not None:
        if existing.request_fingerprint != fingerprint:
            raise ChatConflict("idempotency_conflict", "This key was used for a different request")
        return RunView.from_row(existing), False
    if chat.archived_at is not None:
        raise ChatConflict("chat_archived", "Restore this chat before sending a message")
    require_idle(db, chat.id)
    expected = parse_resource_id("msg", body.expected_leaf_id) if body.expected_leaf_id else None
    if expected != chat.leaf_id:
        raise ChatConflict("stale_leaf", "The selected conversation has changed")
    provider = snapshot_provider(settings)
    user_message = Message(
        id=new_resource_id(),
        chat_id=chat.id,
        role="user",
        parent_message_id=chat.leaf_id,
        content=[part.model_dump() for part in body.content],
    )
    db.add(user_message)
    db.flush()
    assistant = Message(
        id=new_resource_id(),
        chat_id=chat.id,
        role="assistant",
        parent_message_id=user_message.id,
        content=[],
    )
    db.add(assistant)
    db.flush()
    now = datetime.now(UTC)
    run = GenerationRun(
        id=new_resource_id(),
        chat_id=chat.id,
        input_leaf_id=user_message.id,
        output_message_id=assistant.id,
        status="pending",
        provider=provider.provider,
        model=provider.model,
        effective_config=provider.settings,
        idempotency_key=key,
        request_fingerprint=fingerprint,
        lease_expires_at=now + timedelta(seconds=settings.llm_run_lease_seconds),
    )
    db.add(run)
    chat.leaf_id = assistant.id
    chat.revision += 1
    chat.last_activity_at = now
    db.flush()
    return RunView.from_row(run), True


def owned_run(db: Session, chat_id: UUID, run_id: UUID, *, lock: bool = False) -> GenerationRun:
    """Load a generation within a chat already authorized by the caller."""
    query = select(GenerationRun).where(
        GenerationRun.id == run_id, GenerationRun.chat_id == chat_id
    )
    run = db.scalar(query.with_for_update() if lock else query)
    if run is None:
        raise NotFoundError("Generation run not found")
    return run


def request_cancellation(db: Session, chat_id: UUID, run_id: UUID) -> RunView:
    """Idempotently request cancellation while preserving terminal outcomes."""
    run = owned_run(db, chat_id, run_id, lock=True)
    if run.status in ACTIVE_STATUSES and run.cancellation_requested_at is None:
        run.cancellation_requested_at = datetime.now(UTC)
    return RunView.from_row(run)


def lock_generation(db: Session, chat_id: UUID, run_id: UUID) -> GenerationRun | None:
    """Lock the chat before its run and reject work after lease expiry or deletion."""
    if db.scalar(select(Chat.id).where(Chat.id == chat_id).with_for_update()) is None:
        return None
    run = db.scalar(
        select(GenerationRun)
        .where(GenerationRun.id == run_id, GenerationRun.chat_id == chat_id)
        .with_for_update()
    )
    if (
        run is None
        or run.status not in ACTIVE_STATUSES
        or run.lease_expires_at is None
        or run.lease_expires_at <= datetime.now(UTC)
    ):
        return None
    return run


def prepare_run(chat_id: UUID, run_id: UUID, settings: LLMSettings) -> PreparedRun | None:
    """Claim a pending attempt and save exactly which messages enter model context."""
    with SessionLocal.begin() as db:
        run = lock_generation(db, chat_id, run_id)
        if run is None or run.status != "pending" or run.cancellation_requested_at is not None:
            return None
        path = ancestor_path(db, chat_id, run.input_leaf_id, count=CONTEXT_SCAN_LIMIT)
        completed = set(
            db.scalars(
                select(GenerationRun.output_message_id).where(
                    GenerationRun.chat_id == chat_id,
                    GenerationRun.status == "completed",
                    GenerationRun.output_message_id.in_([node.id for node in path]),
                )
            )
        )
        messages: list[ProviderMessage] = []
        input_ids: list[str] = []
        for node in path:
            if node.role == "assistant" and node.id not in completed:
                continue
            text = "\n".join(part["text"] for part in node.content)
            if text:
                messages.append(ProviderMessage(role=node.role, content=text[:MAX_MESSAGE_CHARS]))
                input_ids.append(format_resource_id("msg", node.id))
            if len(messages) == CONTEXT_MESSAGE_LIMIT:
                break
        run.context_message_ids = input_ids[::-1]
        run.status = "running"
        run.started_at = datetime.now(UTC)
        run.lease_expires_at = run.started_at + timedelta(seconds=settings.llm_run_lease_seconds)
        configuration = ProviderConfiguration(run.provider, run.model, run.effective_config)
        return PreparedRun(ChatRequest(messages=messages[::-1]), configuration)


def checkpoint(chat_id: UUID, run_id: UUID, content: str | None, lease_seconds: float) -> bool:
    """Renew the lease, optionally save new text, and check for cancellation."""
    with SessionLocal.begin() as db:
        run = lock_generation(db, chat_id, run_id)
        if run is None or run.cancellation_requested_at is not None:
            return False
        if content is not None:
            db.get_one(Message, run.output_message_id).content = [
                {"type": "markdown", "text": content}
            ]
        run.lease_expires_at = datetime.now(UTC) + timedelta(seconds=lease_seconds)
        return True


def finish_run(
    chat_id: UUID,
    run_id: UUID,
    status: RunStatus,
    content: str,
    completion: Done | None = None,
    problem: ProblemDetail | None = None,
    first_chunk_ms: float | None = None,
) -> RunView | None:
    """Finalize output and run state together, honoring a committed cancellation."""
    with SessionLocal.begin() as db:
        run = lock_generation(db, chat_id, run_id)
        if run is None:
            return None
        if run.cancellation_requested_at is not None:
            status, completion, problem = "cancelled", None, None
        db.get_one(Message, run.output_message_id).content = (
            [{"type": "markdown", "text": content}] if content else []
        )
        now = datetime.now(UTC)
        run.status = status
        run.finished_at = now
        run.lease_expires_at = None
        run.problem = problem.model_dump() if problem is not None else None
        run.first_chunk_ms = first_chunk_ms
        if run.started_at:
            run.elapsed_ms = (now - run.started_at).total_seconds() * 1000
        if completion is not None:
            run.finish_reason = completion.finish_reason
            run.input_tokens = completion.usage.input_tokens
            run.output_tokens = completion.usage.output_tokens
            run.cost_usd = completion.usage.cost_usd
            run.simulated_usage = completion.usage.simulated
            run.first_chunk_ms = completion.first_chunk_ms
            run.elapsed_ms = completion.elapsed_ms
        return RunView.from_row(run)


def recover_expired_runs() -> None:
    """Release expired runs while preserving their last committed output."""
    with SessionLocal.begin() as db:
        now = datetime.now(UTC)
        db.execute(
            update(GenerationRun)
            .where(
                GenerationRun.status.in_(ACTIVE_STATUSES),
                GenerationRun.lease_expires_at <= now,
            )
            .values(status="interrupted", lease_expires_at=None, finished_at=now)
        )
