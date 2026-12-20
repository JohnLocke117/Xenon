"""Verify the chat transport and mock provider without external services."""

import asyncio
import json
import os
import unittest
from dataclasses import replace
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from src.config.llm import LLMSettings
from src.llm.fixtures import FIXTURES
from src.llm.mock import MockProvider
from src.llm.provider import ChatRequest, Delta, Done, Message
from src.llm.service import select_provider

with patch.dict(
    os.environ,
    {
        "DB_PASSWORD": "fixture",
        "BFF_SERVICE_TOKEN": "b" * 40,
        "KEYCLOAK_MANAGEMENT_CLIENT_SECRET": "k" * 40,
        "LLM_PROVIDER": "disabled",
    },
):
    from main import app
    from src.api.public.routers.chat import authenticate_chat, event_lines
    from src.config.settings import get_settings

BODY = {"messages": [{"role": "user", "content": "Hello"}]}


class ChatRouteTests(unittest.TestCase):
    """Exercise the real API route with an isolated authentication override."""

    def setUp(self) -> None:
        """Install cleanup for temporary overrides."""
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.addCleanup(app.dependency_overrides.clear)

    def configure(self, scenario: str = "success", provider: str = "mock") -> None:
        """Inject a fast mock configuration without changing global settings."""
        settings = LLMSettings.model_validate(
            {
                "llm_provider": provider,
                "mock_llm_scenario": scenario,
                "mock_llm_fixture": "mixed",
                "mock_llm_ttft_ms": 0,
                "mock_llm_chunk_delay_ms": 0,
                "mock_llm_chunk_size": 2,
            }
        )
        app.dependency_overrides[authenticate_chat] = lambda: None
        app.dependency_overrides[get_settings] = lambda: replace(get_settings(), llm=settings)

    def test_auth_and_disabled_provider(self) -> None:
        """Require authentication and explicit provider selection."""
        self.assertEqual(self.client.post("/api/v1/chat", json=BODY).status_code, 401)
        self.configure(provider="disabled")
        response = self.client.post("/api/v1/chat", json=BODY)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["code"], "provider_unavailable")

    def test_stream_and_json_agree(self) -> None:
        """Rebuild the complete Markdown and Unicode text across tiny chunks."""
        self.configure()
        response = self.client.post("/api/v1/chat", json={**BODY, "stream": True})
        self.assertEqual(response.headers["Content-Type"], "application/x-ndjson")
        events = [json.loads(line) for line in response.iter_lines()]
        self.assertEqual(events[0]["type"], "start")
        self.assertEqual(events[-1]["type"], "done")
        self.assertTrue(all(event["type"] == "delta" for event in events[1:-1]))
        text = "".join(event["text"] for event in events[1:-1])
        self.assertEqual(text, FIXTURES["mixed"])
        complete = self.client.post("/api/v1/chat", json=BODY).json()
        self.assertEqual(complete["text"], text)
        self.assertEqual(complete["model"], events[0]["model"])
        self.assertNotEqual(complete["request_id"], events[0]["request_id"])
        self.assertEqual(events[-1]["usage"], complete["completion"]["usage"])
        self.assertTrue(events[-1]["usage"]["simulated"])
        self.assertEqual(events[-1]["usage"]["cost_usd"], 0)
        self.assertLessEqual(events[-1]["first_chunk_ms"], events[-1]["elapsed_ms"])

    def test_scenarios(self) -> None:
        """Return HTTP problems before streaming and terminal events afterward."""
        for scenario, status in [("error_before", 502), ("rate_limit", 429)]:
            with self.subTest(scenario=scenario):
                self.configure(scenario)
                response = self.client.post("/api/v1/chat", json={**BODY, "stream": True})
                self.assertEqual(response.status_code, status)
                self.assertIn("application/problem+json", response.headers["Content-Type"])
        for scenario, terminal, detail in [
            ("empty", "done", "stop"),
            ("truncated", "done", "length"),
            ("timeout", "error", "timeout"),
            ("error_midstream", "error", "provider_error"),
        ]:
            with self.subTest(scenario=scenario):
                self.configure(scenario)
                response = self.client.post("/api/v1/chat", json={**BODY, "stream": True})
                events = [json.loads(line) for line in response.iter_lines()]
                self.assertEqual(events[-1]["type"], terminal)
                if terminal == "error":
                    self.assertEqual(events[-1]["problem"]["code"], detail)
                else:
                    self.assertEqual(events[-1]["finish_reason"], detail)
                if scenario == "empty":
                    self.assertEqual(len(events), 2)
                if scenario == "error_midstream":
                    self.assertEqual(events[1]["type"], "delta")


class ChatProviderTests(unittest.IsolatedAsyncioTestCase):
    """Verify independent generation and cancellation without waiting on timers."""

    def test_provider_environment(self) -> None:
        """Read the provider choice from the process environment."""
        with patch.dict(os.environ, {"LLM_PROVIDER": "mock"}, clear=True):
            self.assertIsInstance(select_provider(LLMSettings()), MockProvider)

    async def test_concurrent_generation_and_configured_delays(self) -> None:
        """Keep random jitter and stream state local to each request."""
        settings = LLMSettings(
            llm_provider="mock",
            mock_llm_fixture="short",
            mock_llm_response_chars=6,
            mock_llm_chunk_size=3,
            mock_llm_ttft_ms=20,
            mock_llm_chunk_delay_ms=5,
            mock_llm_jitter_ms=3,
            mock_llm_seed=42,
        )
        provider = select_provider(settings)
        body = ChatRequest(messages=[Message(role="user", content="hi")])

        async def generate() -> list[str]:
            """Return chunks from a fully consumed generation."""
            events = [event async for event in provider.generate(body)]
            self.assertIsInstance(events[-1], Done)
            return [event.text for event in events if isinstance(event, Delta)]

        with patch("src.llm.mock.asyncio.sleep", new_callable=AsyncMock) as sleep:
            first, second = await asyncio.gather(generate(), generate())
        self.assertEqual(first, ["Hap", "py "])
        self.assertEqual(first, second)
        self.assertEqual(
            [call.args[0] for call in sleep.await_args_list],
            [
                0.02,
                0.007,
                0.02,
                0.007,
            ],
        )

    async def test_cancel_during_delay(self) -> None:
        """Cancel the stream and close the provider generator mid-generation."""
        provider = MockProvider(LLMSettings())
        body = ChatRequest(messages=[Message(role="user", content="hi")])
        entered = asyncio.Event()

        async def wait_forever(_: float) -> None:
            """Block until cancellation arrives."""
            entered.set()
            await asyncio.Future()

        events = provider.generate(body)
        stream = event_lines(events)
        await anext(stream)
        with patch("src.llm.mock.asyncio.sleep", side_effect=wait_forever):
            task = asyncio.create_task(anext(stream))
            await entered.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        with self.assertRaises(StopAsyncIteration):
            await anext(events)
