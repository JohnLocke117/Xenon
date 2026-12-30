"""Budget and assemble one provider-independent text request."""

from collections import Counter
from dataclasses import dataclass
from typing import Literal

from src.config.llm import (
    CONTEXT_MESSAGE_LIMIT,
    DEFAULT_OUTPUT_TOKENS,
    FALLBACK_INPUT_TOKENS,
    FALLBACK_OUTPUT_TOKENS,
    MAX_MESSAGE_CHARS,
)
from src.llm.metadata import ModelDetail
from src.llm.provider import ChatRequest, Message
from src.llm.service import ProviderConfiguration

REQUEST_FRAMING_TOKENS = 16
MESSAGE_FRAMING_TOKENS = 8


@dataclass(frozen=True)
class Candidate:
    """A node on the selected path, newest first."""

    id: str
    role: Literal["user", "assistant"]
    text: str
    complete: bool


@dataclass(frozen=True)
class Context:
    """Prepared messages and a redacted record of their selection."""

    request: ChatRequest | None
    message_ids: list[str]
    diagnostics: dict[str, object]


def estimate_message_tokens(text: str) -> int:
    """Use UTF-8 bytes as a conservative text estimate, plus framing."""
    return len(text.encode("utf-8")) + MESSAGE_FRAMING_TOKENS


def assemble(
    path: list[Candidate], configuration: ProviderConfiguration, detail: ModelDetail | None
) -> Context:
    """Keep the current input and a contiguous suffix of eligible earlier turns."""
    model = detail.model if detail else None
    window = model.context_window if model else None
    input_limit = model.max_input_tokens if model else None
    output_limit = model.max_output_tokens if model else None
    configured_output = configuration.parameters.max_output_tokens
    default_output = DEFAULT_OUTPUT_TOKENS if window is None else max(1, window // 4)
    reserve = configured_output or min(DEFAULT_OUTPUT_TOKENS, default_output)
    reserve = min(reserve, output_limit or FALLBACK_OUTPUT_TOKENS)
    input_budget = input_limit
    if window is None:
        input_budget = min(input_limit or FALLBACK_INPUT_TOKENS, FALLBACK_INPUT_TOKENS)
    else:
        remaining = max(0, window - reserve)
        input_budget = min(remaining, input_limit) if input_limit is not None else remaining

    account = configuration.system_instructions
    project = configuration.project_instructions
    instructions = account
    sources = ["account"] if account is not None else []
    if project is not None:
        sources.append("project")
        instructions = (
            "Follow project instructions where they conflict with account defaults."
            f"\n\nAccount defaults:\n{account}\n\nProject instructions:\n{project}"
            if account is not None
            else project
        )
    current, *history = path
    required = REQUEST_FRAMING_TOKENS + estimate_message_tokens(current.text)
    if instructions is not None:
        required += estimate_message_tokens(instructions)

    selected: list[Candidate] = []
    excluded: Counter[str] = Counter()
    used = required
    if required <= input_budget:
        selected.append(current)
        assistant: Candidate | None = None
        cutoff: str | None = None
        for candidate in history:
            if not candidate.complete:
                excluded["incomplete_assistant"] += 1
            elif not candidate.text:
                excluded["empty"] += 1
            elif candidate.role == "assistant":
                if assistant is not None:
                    excluded["unpaired_assistant"] += 1
                assistant = candidate
            else:
                turn = [assistant, candidate] if assistant is not None else [candidate]
                assistant = None
                cost = sum(estimate_message_tokens(node.text[:MAX_MESSAGE_CHARS]) for node in turn)
                if cutoff is None:
                    if len(selected) + len(turn) > CONTEXT_MESSAGE_LIMIT:
                        cutoff = "message_limit"
                    elif used + cost > input_budget:
                        cutoff = "input_budget"
                if cutoff is None:
                    selected.extend(turn)
                    used += cost
                else:
                    excluded[cutoff] += len(turn)
        if assistant is not None:
            excluded["unpaired_assistant"] += 1
    else:
        excluded["required_context_exceeds_budget"] = len(path)

    selected.reverse()
    request = (
        ChatRequest(
            messages=[
                Message(role=node.role, content=node.text[:MAX_MESSAGE_CHARS]) for node in selected
            ],
            system_instructions=instructions,
            max_output_tokens=reserve,
        )
        if selected
        else None
    )
    return Context(
        request=request,
        message_ids=[node.id for node in selected],
        diagnostics={
            "version": 1,
            "input_budget_tokens": input_budget,
            "output_budget_tokens": reserve,
            "required_input_tokens_estimated": required,
            "input_tokens_estimated": used if request is not None else None,
            "estimation_method": "utf8_bytes_with_framing",
            "limit_source": detail.source if model is not None and detail is not None else "local",
            "metadata_freshness": detail.freshness if detail else "unavailable",
            "metadata_retrieved_at": (
                detail.retrieved_at.isoformat() if detail and detail.retrieved_at else None
            ),
            "model_context_window": window,
            "model_input_limit_tokens": input_limit,
            "model_output_limit_tokens": output_limit,
            "fallback_input_limit": window is None,
            "fallback_output_limit": output_limit is None,
            "instruction_sources": sources,
            "project_id": configuration.project_id,
            "scanned_messages": len(path),
            "excluded_messages": dict(excluded),
            "character_capped_message_ids": [
                node.id for node in selected if len(node.text) > MAX_MESSAGE_CHARS
            ],
        },
    )
