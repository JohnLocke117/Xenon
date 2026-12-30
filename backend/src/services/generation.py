"""Run a provider within the request and encode durable lifecycle events as SSE."""

import asyncio
import json
import logging
from collections.abc import AsyncGenerator
from contextlib import aclosing
from time import monotonic

from anyio import CancelScope
from sqlalchemy.exc import SQLAlchemyError

from src.api.models.chat_model import RunView
from src.config.llm import LLMSettings
from src.db.models.chat import RunStatus
from src.db.resource_id import parse_resource_id
from src.exceptions.problem_detail import ProblemDetail
from src.llm.metadata import metadata
from src.llm.provider import Delta, Done, ProviderError
from src.llm.service import ProviderConfiguration, load_provider
from src.services.chat_runs import checkpoint, finish_run, prepare_run

logger = logging.getLogger(__name__)


def sse(event: str, data: dict[str, object]) -> str:
    """Encode a single SSE event with a one-line JSON payload."""
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


async def stream_run(
    accepted: RunView, settings: LLMSettings, configuration: ProviderConfiguration
) -> AsyncGenerator[str]:
    """Stream a committed run, saving terminal output on completion or disconnect."""
    chat_id = parse_resource_id("chat", accepted.chat_id)
    run_id = parse_resource_id("run", accepted.id)
    chunks: list[str] = []
    status: RunStatus = "cancelled"
    completion: Done | None = None
    problem: ProblemDetail | None = None
    first_chunk_ms: float | None = None
    started = monotonic()
    saved: RunView | None = None
    try:
        yield sse("accepted", accepted.model_dump(mode="json"))
        deadline = started + settings.llm_generation_timeout_seconds
        async with asyncio.timeout(max(0, deadline - monotonic())):
            detail = None
            if configuration.provider == "openrouter":
                detail = await asyncio.to_thread(
                    metadata.model,
                    configuration.provider,
                    configuration.model,
                    settings.llm_metadata_ttl_seconds,
                )
            prepared = await asyncio.to_thread(
                prepare_run, chat_id, run_id, settings, configuration, detail
            )
        if prepared is not None:
            provider = load_provider(configuration)
            async with aclosing(provider.generate(prepared)) as events:
                pending = asyncio.ensure_future(anext(events))
                saved_chunks = 0
                next_checkpoint = monotonic() + settings.llm_checkpoint_seconds
                try:
                    while True:
                        now = monotonic()
                        if now >= deadline:
                            raise TimeoutError
                        remaining = max(0, min(deadline, next_checkpoint) - now)
                        ready, _ = await asyncio.wait({pending}, timeout=remaining)
                        if monotonic() >= deadline:
                            raise TimeoutError
                        if monotonic() >= next_checkpoint:
                            content = "".join(chunks) if len(chunks) != saved_chunks else None
                            active = await asyncio.to_thread(
                                checkpoint,
                                chat_id,
                                run_id,
                                content,
                                settings.llm_run_lease_seconds,
                            )
                            if not active:
                                break
                            saved_chunks = len(chunks)
                            next_checkpoint = monotonic() + settings.llm_checkpoint_seconds
                            if not ready:
                                yield ": keepalive\n\n"
                        if not ready:
                            continue
                        event = pending.result()
                        if isinstance(event, Done):
                            status, completion = "completed", event
                            break
                        pending = asyncio.ensure_future(anext(events))
                        if isinstance(event, Delta):
                            if first_chunk_ms is None:
                                first_chunk_ms = (monotonic() - started) * 1000
                            chunks.append(event.text)
                            yield sse("delta", {"text": event.text})
                finally:
                    with CancelScope(shield=True):
                        pending.cancel()
                        await asyncio.gather(pending, return_exceptions=True)
    except TimeoutError:
        status = "failed"
        problem = ProviderError(504, "timeout", "The model request timed out.").to_problem()
    except ProviderError as exc:
        status, problem = "failed", exc.to_problem()
    except StopAsyncIteration:
        status = "failed"
        problem = ProviderError(502, "provider_error", "The model ended early.").to_problem()
    except Exception:
        logger.exception("Generation execution failed", extra={"run_id": accepted.id})
        status = "failed"
        problem = ProviderError(
            502, "generation_failed", "The response stopped unexpectedly."
        ).to_problem()
    finally:
        with CancelScope(shield=True):
            try:
                saved = await asyncio.to_thread(
                    finish_run,
                    chat_id,
                    run_id,
                    status,
                    "".join(chunks),
                    completion,
                    problem,
                    first_chunk_ms,
                )
            except SQLAlchemyError:
                logger.exception("Generation finalization failed", extra={"run_id": accepted.id})
    if saved is not None:
        yield sse("terminal", saved.model_dump(mode="json"))
    else:
        problem = ProviderError(
            503, "generation_state_unavailable", "Reload the conversation to check the result."
        ).to_problem()
        yield sse("error", problem.model_dump(mode="json"))
