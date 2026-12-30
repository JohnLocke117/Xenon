"""Generate reproducible text and model behavior with no external calls."""

import asyncio
from collections.abc import AsyncGenerator
from random import Random
from time import perf_counter

from src.config.llm import MockSettings

from .fixtures import FIXTURES
from .provider import ChatRequest, Delta, Done, Event, ProviderError, Usage


class MockProvider:
    """Use one immutable configuration snapshot for independent generations."""

    def __init__(self, settings: MockSettings) -> None:
        """Keep the validated application configuration."""
        self.settings = settings

    def generate(self, request: ChatRequest) -> AsyncGenerator[Event]:
        """Validate setup and open a simulated generation."""
        match self.settings.mock_llm_scenario:
            case "error_before":
                raise ProviderError(502, "provider_error", "The model could not start.")
            case "rate_limit":
                raise ProviderError(429, "rate_limit", "The model is rate limited.")
        return self._generate(request)

    async def _generate(self, request: ChatRequest) -> AsyncGenerator[Event]:
        """Emit chunks with cancellable delays and report simulated usage."""
        settings = self.settings
        scenario = settings.mock_llm_scenario
        started = perf_counter()
        delay = settings.mock_llm_ttft_ms * (5 if scenario == "slow_start" else 1)
        await asyncio.sleep(delay / 1000)
        if scenario == "timeout":
            raise ProviderError(504, "timeout", "The model request timed out.")

        text = FIXTURES[settings.mock_llm_fixture]
        limit = settings.mock_llm_response_chars
        if limit is not None and limit > len(text):
            text = ((text + "\n\n") * (limit // (len(text) + 2) + 1))[:limit]
        text = text[:limit]
        if scenario == "empty":
            text = ""
        if scenario == "truncated":
            text = text[: len(text) // 2]
        output_limit = request.max_output_tokens * 4
        capped = len(text) > output_limit
        text = text[:output_limit]
        instruction_chars = len(request.system_instructions or "")
        rng = Random(settings.mock_llm_seed)
        chunk_size = settings.mock_llm_chunk_size
        if scenario == "error_midstream" and len(text) > 1:
            chunk_size = min(chunk_size, len(text) // 2)

        first_chunk_ms = None
        for offset in range(0, len(text), chunk_size):
            if offset:
                inter_chunk = settings.mock_llm_chunk_delay_ms
                inter_chunk *= 5 if scenario == "slow_stream" else 1
                jitter = rng.randint(-settings.mock_llm_jitter_ms, settings.mock_llm_jitter_ms)
                await asyncio.sleep(max(0, inter_chunk + jitter) / 1000)
            else:
                first_chunk_ms = (perf_counter() - started) * 1000
            yield Delta(text=text[offset : offset + chunk_size])
            if scenario == "error_midstream" and offset + chunk_size >= len(text) // 2:
                break
        if scenario == "error_midstream":
            raise ProviderError(502, "provider_error", "The model stopped unexpectedly.")
        yield Done(
            finish_reason="length" if capped or scenario == "truncated" else "stop",
            usage=Usage(
                input_tokens=(instruction_chars + 3) // 4
                + sum((len(message.content) + 3) // 4 for message in request.messages),
                output_tokens=(len(text) + 3) // 4,
                simulated=True,
                cost_usd=0,
            ),
            elapsed_ms=(perf_counter() - started) * 1000,
            first_chunk_ms=first_chunk_ms,
        )
