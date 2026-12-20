"""Verify provider independence and the chat API's authentication boundary."""

import asyncio
import os
import unittest
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

from src.config.llm import LLMSettings
from src.db.resource_id import format_resource_id, new_resource_id, parse_resource_id
from src.llm.mock import MockProvider
from src.llm.provider import ChatRequest, Delta, Done, Message
from src.llm.service import load_provider, snapshot_provider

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


class ChatRouteTests(unittest.TestCase):
    """Exercise authentication and typed IDs without a database."""

    def test_auth_and_legacy_removal(self) -> None:
        """Require a bearer credential and remove the snapshot endpoint."""
        client = TestClient(app)
        self.addCleanup(client.close)
        self.assertEqual(client.get("/api/v1/chats").status_code, 401)
        self.assertEqual(client.post("/api/v1/chat", json={}).status_code, 404)

    def test_resource_id_round_trip(self) -> None:
        """Reject UUID versions, wrong types, and noncanonical encodings."""
        value = new_resource_id()
        public = format_resource_id("chat", value)
        self.assertEqual(parse_resource_id("chat", public), value)
        for invalid in (
            public.upper(),
            "chat_" + str(value),
            public.replace("chat_", "msg_"),
            "chat_00000000000040008000000000000000",
            "chat_not_an_id",
        ):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                parse_resource_id("chat", invalid)


class ChatProviderTests(unittest.IsolatedAsyncioTestCase):
    """Verify independent generation and cancellation without waiting on timers."""

    def test_provider_environment(self) -> None:
        """Read the provider choice from the process environment."""
        with patch.dict(os.environ, {"LLM_PROVIDER": "mock"}, clear=True):
            config = snapshot_provider(LLMSettings())
        self.assertIsInstance(load_provider(config.provider, config.settings), MockProvider)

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
        config = snapshot_provider(settings)
        provider = load_provider(config.provider, config.settings)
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
        with patch("src.llm.mock.asyncio.sleep", side_effect=wait_forever):
            task = asyncio.create_task(anext(events))
            await entered.wait()
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
        with self.assertRaises(StopAsyncIteration):
            await anext(events)
