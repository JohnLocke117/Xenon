"""Adapt the fixed OpenRouter API to Xenon's normalized text stream."""

import json
from collections.abc import AsyncGenerator
from decimal import Decimal
from time import monotonic
from typing import Literal

import httpx
from pydantic import BaseModel, Field, SecretStr, ValidationError

from src.api.models.llm_model import InferenceParameters
from src.llm.credentials import validate_api_key
from src.llm.provider import ChatRequest, Delta, Done, Event, ProviderError, Usage

BASE_URL = "https://openrouter.ai/api/v1"
TIMEOUT = httpx.Timeout(30, connect=8)


def upstream_error(status: int) -> ProviderError:
    """Map provider status codes without copying upstream error text."""
    match status:
        case 401 | 403:
            return ProviderError(422, "provider_authentication", "Check the OpenRouter API key.")
        case 402:
            return ProviderError(402, "provider_credits", "Add credits to the OpenRouter account.")
        case 400 | 404 | 422:
            return ProviderError(
                422,
                "provider_request_rejected",
                "OpenRouter rejected the request. Check model access, parameters and input size.",
            )
        case 408 | 504:
            return ProviderError(504, "provider_timeout", "OpenRouter timed out.")
        case 429:
            return ProviderError(
                429, "provider_rate_limit", "OpenRouter is rate limiting requests."
            )
        case _:
            return ProviderError(
                502, "provider_unavailable", "OpenRouter could not serve the request."
            )


def headers(key: SecretStr) -> dict[str, str]:
    validate_api_key(key)
    return {"Authorization": "Bearer " + key.get_secret_value()}


def test_connection(key: SecretStr) -> None:
    """Check the key through OpenRouter's API without starting inference."""
    try:
        with httpx.Client(timeout=TIMEOUT, follow_redirects=False, trust_env=False) as client:
            with client.stream("GET", BASE_URL + "/key", headers=headers(key)) as response:
                if response.status_code != 200:
                    raise upstream_error(response.status_code)
    except httpx.TimeoutException:
        raise upstream_error(504) from None
    except httpx.HTTPError:
        raise upstream_error(502) from None


class RouterUsage(BaseModel):
    prompt_tokens: int | None = Field(default=None, ge=0, le=2_147_483_647)
    completion_tokens: int | None = Field(default=None, ge=0, le=2_147_483_647)
    cost: Decimal | None = Field(default=None, ge=0, lt=10_000_000_000)


class RouterDelta(BaseModel):
    content: str | None = None


class RouterChoice(BaseModel):
    delta: RouterDelta | None = None
    finish_reason: str | None = None
    error: object | None = None


class RouterChunk(BaseModel):
    model: str | None = Field(default=None, max_length=255)
    choices: list[RouterChoice] = Field(default_factory=list)
    usage: RouterUsage | None = None
    error: object | None = None


def decode_chunk(data: str) -> RouterChunk:
    """Validate only the fields consumed by Xenon."""
    try:
        raw = json.loads(data, parse_float=Decimal)
        return RouterChunk.model_validate(raw)
    except ValueError, ValidationError:
        raise ProviderError(
            502, "provider_protocol", "OpenRouter returned an invalid stream."
        ) from None


class OpenRouterProvider:
    """Stream text from a single model and credential captured at admission."""

    def __init__(self, model: str, parameters: InferenceParameters, key: SecretStr) -> None:
        self.model = model
        self.parameters = parameters
        self.key = key

    async def generate(self, request: ChatRequest) -> AsyncGenerator[Event]:
        messages = [message.model_dump() for message in request.messages]
        if request.system_instructions is not None:
            messages.insert(0, {"role": "system", "content": request.system_instructions})
        payload: dict[str, object] = {
            "model": self.model,
            "messages": messages,
            "max_tokens": request.max_output_tokens,
            "stream": True,
            "stream_options": {"include_usage": True},
            "provider": {"allow_fallbacks": False, "require_parameters": True},
        }
        if self.parameters.temperature is not None:
            payload["temperature"] = self.parameters.temperature
        started = monotonic()
        first_chunk: float | None = None
        model: str | None = None
        usage = RouterUsage()
        finish: Literal["stop", "length"] | None = None
        done = False
        try:
            async with (
                httpx.AsyncClient(
                    timeout=TIMEOUT, follow_redirects=False, trust_env=False
                ) as client,
                client.stream(
                    "POST", BASE_URL + "/chat/completions", headers=headers(self.key), json=payload
                ) as response,
            ):
                if response.status_code != 200:
                    raise upstream_error(response.status_code)
                async for line in response.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        done = True
                        break
                    chunk = decode_chunk(data)
                    if chunk.error is not None:
                        raise upstream_error(502)
                    model = chunk.model or model
                    if chunk.usage is not None:
                        usage = chunk.usage
                    for choice in chunk.choices:
                        if choice.error is not None or choice.finish_reason == "error":
                            raise upstream_error(502)
                        if choice.finish_reason in ("stop", "length"):
                            finish = "length" if choice.finish_reason == "length" else "stop"
                        elif choice.finish_reason is not None:
                            raise ProviderError(
                                422,
                                "provider_finish_reason",
                                "The model could not complete this text response.",
                            )
                        if choice.delta is not None and choice.delta.content:
                            if first_chunk is None:
                                first_chunk = (monotonic() - started) * 1000
                            yield Delta(type="delta", text=choice.delta.content)
        except httpx.TimeoutException:
            raise upstream_error(504) from None
        except httpx.HTTPError:
            raise upstream_error(502) from None
        if not done or finish is None:
            raise ProviderError(502, "provider_interrupted", "OpenRouter ended the stream early.")
        yield Done(
            type="done",
            finish_reason=finish,
            usage=Usage(
                input_tokens=usage.prompt_tokens,
                output_tokens=usage.completion_tokens,
                cost_usd=usage.cost,
            ),
            actual_model=model,
            elapsed_ms=(monotonic() - started) * 1000,
            first_chunk_ms=first_chunk,
        )
