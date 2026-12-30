"""Exercise model catalog and provider contracts without network access."""

import json
import os
import unittest
from decimal import Decimal
from unittest.mock import Mock, patch

import httpx
from pydantic import SecretStr

from src.api.models.llm_model import InferenceParameters
from src.llm.credentials import PostgresCredentialStore
from src.llm.metadata import ModelMetadataResolver, parse_catalog
from src.llm.openrouter import OpenRouterProvider
from src.llm.openrouter import test_connection as check_connection
from src.llm.provider import ChatRequest, Delta, Done, Message, ProviderError

MODEL = "vendor/model"
CATALOG = {
    "openrouter": {
        "models": {
            MODEL: {
                "id": MODEL,
                "name": "A model",
                "temperature": False,
                "limit": {"context": 16000, "output": 1000},
                "cost": {"input": Decimal("0.125"), "output": 0},
                "modalities": {"input": ["text"], "output": ["text"]},
            }
        }
    },
    "vendor": {"models": {MODEL: {"id": MODEL, "cost": {"input": 100}}}},
}


class MetadataTests(unittest.TestCase):
    def test_normalization_preserves_provider_and_unknown_values(self) -> None:
        model = parse_catalog(CATALOG)["openrouter", MODEL]
        self.assertEqual(model.input_price, Decimal("0.125"))
        self.assertEqual(model.output_price, Decimal("0"))
        self.assertEqual(model.input_modalities, ("text",))
        self.assertFalse(model.temperature)
        self.assertIsNone(model.tools)
        self.assertIsNone(model.cached_input_price)
        self.assertIsNone(model.max_input_tokens)
        with self.assertRaises(ValueError):
            parse_catalog({"openrouter": {"models": {}}})

    def test_cache_retains_last_good_and_recovers(self) -> None:
        source = Mock()
        catalog = parse_catalog(CATALOG)
        source.fetch.side_effect = [catalog, ValueError(), ValueError(), catalog]
        resolver = ModelMetadataResolver(source)
        with patch("src.llm.metadata.monotonic") as clock:
            clock.return_value = 0
            self.assertEqual(resolver.models("openrouter", 10).freshness, "fresh")
            self.assertIsNone(resolver.model("openrouter", "vendor/missing", 10).model)
            self.assertEqual(source.fetch.call_count, 1)
            clock.return_value = 11
            self.assertEqual(resolver.model("openrouter", MODEL, 10).freshness, "stale")
            self.assertEqual(resolver.peek("openrouter", MODEL), catalog["openrouter", MODEL])
            self.assertEqual(source.fetch.call_count, 3)
            clock.return_value = 15
            self.assertEqual(resolver.models("openrouter", 10).freshness, "stale")
            clock.return_value = 22
            self.assertEqual(resolver.models("openrouter", 10).freshness, "fresh")
            self.assertEqual(source.fetch.call_count, 4)

    def test_cold_outage_leaves_metadata_unavailable(self) -> None:
        source = Mock()
        source.fetch.side_effect = httpx.ConnectError("fixture")
        resolver = ModelMetadataResolver(source)
        report = resolver.model("openrouter", MODEL, 60)
        self.assertEqual(report.freshness, "unavailable")
        self.assertIsNone(report.retrieved_at)
        self.assertIsNone(report.model)


class CredentialStoreTests(unittest.TestCase):
    def test_create_reports_unconfigured_storage_before_writing(self) -> None:
        for encryption_key in (None, SecretStr("invalid!"), SecretStr("dGVzdA==")):
            with self.subTest(encryption_key=encryption_key):
                db = Mock()
                store = PostgresCredentialStore(db, Mock(LLM_CREDENTIAL_KEY=encryption_key))
                with self.assertRaises(ProviderError) as caught:
                    store.create("owner", "OpenRouter", "openrouter", SecretStr("fixture-token"))
                self.assertEqual(caught.exception.status_code, 503)
                self.assertEqual(caught.exception.extensions["code"], "credential_unavailable")
                self.assertIn("API key storage is not configured", caught.exception.detail)
                db.add.assert_not_called()


class OpenRouterTests(unittest.IsolatedAsyncioTestCase):
    async def test_usage_and_text_stream(self) -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            self.assertEqual(str(request.url), "https://openrouter.ai/api/v1/chat/completions")
            self.assertEqual(request.headers["Authorization"], "Bearer unit-test-key")
            payload = json.loads(request.content)
            self.assertEqual(payload["max_tokens"], 64)
            self.assertEqual(
                payload["messages"],
                [
                    {"role": "system", "content": "Be concise."},
                    {"role": "user", "content": "Hello"},
                ],
            )
            return httpx.Response(
                200,
                text=(
                    ": processing\n\n"
                    'data: {"model":"vendor/served","choices":[{"delta":{"content":"Hi"}}]}\n\n'
                    'data: {"choices":[{"finish_reason":"stop"}]}\n\n'
                    'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":1,'
                    '"cost":0.0001234567}}\n\n'
                    "data: [DONE]\n\n"
                ),
            )

        client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
        provider = OpenRouterProvider(
            MODEL, InferenceParameters(max_output_tokens=50), SecretStr("unit-test-key")
        )
        with patch("src.llm.openrouter.httpx.AsyncClient", return_value=client):
            events = [
                event
                async for event in provider.generate(
                    ChatRequest(
                        max_output_tokens=64,
                        system_instructions="Be concise.",
                        messages=[Message(role="user", content="Hello")],
                    )
                )
            ]
        self.assertEqual(events[0], Delta(type="delta", text="Hi"))
        self.assertIsInstance(events[1], Done)
        done = events[1]
        self.assertEqual(done.usage.cost_usd, Decimal("0.0001234567"))
        self.assertEqual(done.actual_model, "vendor/served")

    async def test_provider_errors_are_sanitized_and_stream_is_never_retried(self) -> None:
        request = ChatRequest(
            max_output_tokens=64, messages=[Message(role="user", content="Hello")]
        )
        provider = OpenRouterProvider(MODEL, InferenceParameters(), SecretStr("unit-test-key"))
        for status, body, code in (
            (401, "unit-test-key", "provider_authentication"),
            (402, "unit-test-key", "provider_credits"),
            (422, "System instructions are not supported", "provider_request_rejected"),
            (429, "unit-test-key", "provider_rate_limit"),
            (307, "unit-test-key", "provider_unavailable"),
            (200, 'data: {"error":{"message":"unit-test-key"}}\n', "provider_unavailable"),
            (200, "data: unit-test-key\n", "provider_protocol"),
            (200, 'data: {"choices":[{"delta":{"content":"partial"}}]}\n', "provider_interrupted"),
        ):
            respond = Mock(return_value=httpx.Response(status, text=body))
            client = httpx.AsyncClient(transport=httpx.MockTransport(respond))
            with (
                self.subTest(code=code),
                patch("src.llm.openrouter.httpx.AsyncClient", return_value=client),
                self.assertRaises(ProviderError) as raised,
            ):
                async for _ in provider.generate(request):
                    pass
            self.assertEqual(raised.exception.to_problem().code, code)
            self.assertNotIn("unit-test-key", str(raised.exception))
            respond.assert_called_once()

    def test_connection_checks_key_without_inference(self) -> None:
        def respond(request: httpx.Request) -> httpx.Response:
            self.assertEqual(request.method, "GET")
            self.assertEqual(str(request.url), "https://openrouter.ai/api/v1/key")
            return httpx.Response(200)

        client = httpx.Client(transport=httpx.MockTransport(respond))
        with patch("src.llm.openrouter.httpx.Client", return_value=client):
            check_connection(SecretStr("unit-test-key"))


@unittest.skipUnless(
    os.getenv("XENON_OPENROUTER_TEST_API_KEY") and os.getenv("XENON_OPENROUTER_TEST_MODEL"),
    "Set an OpenRouter smoke-test key and model to opt in to a billable request",
)
class LiveOpenRouterSmokeTest(unittest.IsolatedAsyncioTestCase):
    async def test_chat_completion(self) -> None:
        key = SecretStr(os.environ["XENON_OPENROUTER_TEST_API_KEY"])
        model = os.environ["XENON_OPENROUTER_TEST_MODEL"]
        provider = OpenRouterProvider(model, InferenceParameters(max_output_tokens=64), key)
        request = ChatRequest(
            max_output_tokens=64,
            messages=[Message(role="user", content="Reply with one word: ready.")],
        )
        result = [event async for event in provider.generate(request)]
        self.assertIsInstance(result[-1], Done)
        self.assertTrue(any(isinstance(event, Delta) and event.text for event in result))
