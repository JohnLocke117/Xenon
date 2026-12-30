"""Commit turns and enforce durable generation state transitions."""

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from uuid import UUID

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from src.api.models.chat_model import EditRun, RegenerateRun, RunSubmission, RunView
from src.config.llm import CONTEXT_SCAN_LIMIT, LLMSettings
from src.config.settings import Settings
from src.db.models.chat import ACTIVE_STATUSES, Chat, GenerationRun, Message, RunStatus
from src.db.models.user import User
from src.db.resource_id import format_resource_id, new_resource_id, parse_resource_id
from src.db.session import SessionLocal
from src.exceptions.exceptions import NotFoundError
from src.exceptions.problem_detail import ProblemDetail
from src.llm.context import Candidate, assemble
from src.llm.metadata import ModelDetail
from src.llm.provider import ChatRequest, Done, ProviderError
from src.llm.service import ProviderConfiguration
from src.services.chat import (
    ChatConflict,
    ancestor_path,
    extend_leaf,
    move_leaf,
    owned_chat,
    path_contains,
    require_idle,
    require_selected_leaf,
)
from src.services.llm_configurations import ConfigurationService
from src.services.projects import owned_project
from src.services.resources import lock_active_owner


def turn_input(db: Session, chat: Chat, body: RunSubmission) -> UUID:
    """Reuse the original input for regeneration or add a user node."""
    parent_id = chat.leaf_id
    if isinstance(body, (EditRun, RegenerateRun)):
        target_id = parse_resource_id("msg", body.target_message_id)
        target = db.scalar(
            select(Message).where(Message.chat_id == chat.id, Message.id == target_id)
        )
        expected_role = "assistant" if isinstance(body, RegenerateRun) else "user"
        if target is None:
            raise NotFoundError("Message not found")
        if (
            target.role != expected_role
            or chat.leaf_id is None
            or not path_contains(db, chat.id, chat.leaf_id, target.id)
        ):
            raise ChatConflict("invalid_turn_target", "Choose a message on the selected path")
        parent_id = target.parent_message_id
        if isinstance(body, RegenerateRun):
            if parent_id is None:
                raise ChatConflict("invalid_turn_target", "The assistant message has no input")
            return parent_id

    user = Message(
        id=new_resource_id(),
        chat_id=chat.id,
        role="user",
        parent_message_id=parent_id,
        content=[part.model_dump() for part in body.content],
    )
    db.add(user)
    db.flush()
    return user.id


def admit_turn(
    db: Session,
    user_id: str,
    chat_id: UUID,
    body: RunSubmission,
    key: str,
    settings: Settings,
) -> tuple[RunView, ProviderConfiguration | None]:
    """Persist a new turn or recover the original run for the same submission."""
    lock_active_owner(db, user_id, exclusive=True)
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
        return RunView.from_row(existing), None
    if chat.archived_at is not None:
        raise ChatConflict("chat_archived", "Restore this chat before sending a message")
    require_idle(db, chat.id)
    expected = parse_resource_id("msg", body.expected_leaf_id) if body.expected_leaf_id else None
    require_selected_leaf(chat, expected)
    project = owned_project(db, user_id, chat.project_id) if chat.project_id is not None else None
    provider = replace(
        ConfigurationService(db, user_id, settings).resolve(),
        project_id=format_resource_id("proj", project.id) if project is not None else None,
        project_instructions=project.instructions if project is not None else None,
        system_instructions=db.scalar(
            select(User.custom_instructions).where(User.user_id == user_id)
        ),
    )
    input_id = turn_input(db, chat, body)
    assistant = Message(
        id=new_resource_id(),
        chat_id=chat.id,
        role="assistant",
        parent_message_id=input_id,
        content=[],
    )
    db.add(assistant)
    db.flush()
    now = datetime.now(UTC)
    run = GenerationRun(
        id=new_resource_id(),
        chat_id=chat.id,
        input_leaf_id=input_id,
        output_message_id=assistant.id,
        status="pending",
        provider=provider.provider,
        model=provider.model,
        effective_config=provider.public_settings(),
        configuration_id=provider.id,
        configuration_version=provider.version,
        credential_version=provider.credential_version,
        idempotency_key=key,
        request_fingerprint=fingerprint,
        lease_expires_at=now + timedelta(seconds=settings.llm.llm_run_lease_seconds),
    )
    db.add(run)
    if isinstance(body, (EditRun, RegenerateRun)):
        move_leaf(db, chat, assistant.id)
    else:
        extend_leaf(db, chat, assistant.id)
    chat.last_activity_at = now
    db.flush()
    return RunView.from_row(run), provider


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


def prepare_run(
    chat_id: UUID,
    run_id: UUID,
    settings: LLMSettings,
    configuration: ProviderConfiguration,
    detail: ModelDetail | None,
) -> ChatRequest | None:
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
        context = assemble(
            [
                Candidate(
                    id=format_resource_id("msg", node.id),
                    role=node.role,
                    text="\n".join(part["text"] for part in node.content),
                    complete=node.role == "user" or node.id in completed,
                )
                for node in path
            ],
            configuration,
            detail,
        )
        run.context_message_ids = context.message_ids
        run.context_metadata = context.diagnostics
        run.status = "running"
        run.started_at = datetime.now(UTC)
        run.lease_expires_at = run.started_at + timedelta(seconds=settings.llm_run_lease_seconds)
    if context.request is None:
        raise ProviderError(
            422,
            "context_budget_exceeded",
            "Shorten your message or custom instructions, reduce the output limit, "
            "or switch to a model with a larger context window.",
        )
    return context.request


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
            run.actual_model = completion.actual_model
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
