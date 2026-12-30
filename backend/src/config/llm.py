"""Validate process settings for language model generation."""

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

MAX_MESSAGE_CHARS = 16_000
MAX_INSTRUCTION_CHARS = 4_000
MAX_SYSTEM_INSTRUCTION_CHARS = 2 * MAX_INSTRUCTION_CHARS + 256
DEFAULT_OUTPUT_TOKENS = 2_048
FALLBACK_INPUT_TOKENS = 32_768
FALLBACK_OUTPUT_TOKENS = 4_096
CONTEXT_MESSAGE_LIMIT = 40
CONTEXT_SCAN_LIMIT = 2 * CONTEXT_MESSAGE_LIMIT


class MockSettings(BaseModel):
    """Describe the non-secret settings used by the mock provider."""

    model_config = ConfigDict(frozen=True)

    mock_llm_ttft_ms: int = Field(default=300, ge=0, le=30_000)
    mock_llm_chunk_delay_ms: int = Field(default=25, ge=0, le=5_000)
    mock_llm_chunk_size: int = Field(default=8, ge=1, le=4096)
    mock_llm_jitter_ms: int = Field(default=0, ge=0, le=5_000)
    mock_llm_response_chars: int | None = Field(default=None, ge=0, le=MAX_MESSAGE_CHARS)
    mock_llm_seed: int = 42
    mock_llm_fixture: Literal["default", "short", "technical", "mixed"] = "default"
    mock_llm_scenario: Literal[
        "success",
        "slow_start",
        "slow_stream",
        "empty",
        "error_before",
        "error_midstream",
        "timeout",
        "rate_limit",
        "truncated",
    ] = "success"


class LLMSettings(BaseSettings, MockSettings):
    """Set mock defaults and control the request-scoped generation lifecycle."""

    model_config = SettingsConfigDict(extra="ignore")
    llm_metadata_ttl_seconds: float = Field(default=3600, gt=0)
    llm_generation_timeout_seconds: float = Field(default=180, gt=0)
    llm_checkpoint_seconds: float = Field(default=2, gt=0, le=10)
    llm_run_lease_seconds: float = Field(default=30, gt=10)
