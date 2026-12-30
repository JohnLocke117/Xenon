"""Verify context budgeting independently of persistence and inference."""

import unittest
from dataclasses import replace
from datetime import UTC, datetime
from uuid import uuid4

from src.api.models.llm_model import InferenceParameters
from src.config.llm import FALLBACK_INPUT_TOKENS, FALLBACK_OUTPUT_TOKENS
from src.llm.context import Candidate, assemble
from src.llm.metadata import ModelDetail, ModelMetadata
from src.llm.service import ProviderConfiguration


class ContextTests(unittest.TestCase):
    def setUp(self) -> None:
        self.configuration = ProviderConfiguration(
            id=uuid4(),
            version=1,
            provider="openrouter",
            model="vendor/fixture",
            parameters=InferenceParameters(max_output_tokens=80),
            system_instructions="Be concise.",
        )
        self.detail = ModelDetail(
            freshness="fresh",
            retrieved_at=datetime.now(UTC),
            model=ModelMetadata(
                provider="openrouter",
                id="vendor/fixture",
                name="Fixture",
                context_window=200,
                max_input_tokens=105,
                max_output_tokens=60,
            ),
        )
        self.current = Candidate("current", "user", "Latest request", True)

    def test_preserves_current_input_and_complete_recent_turns(self) -> None:
        path = [
            self.current,
            Candidate("partial", "assistant", "Partial response", False),
            Candidate("new", "user", "Use Python", True),
            Candidate("old-assistant", "assistant", "x" * 50, True),
            Candidate("old-user", "user", "y" * 50, True),
        ]
        context = assemble(path, self.configuration, self.detail)
        self.assertEqual(context, assemble(path, self.configuration, self.detail))
        self.assertEqual(context.message_ids, ["new", "current"])
        self.assertEqual(
            context.diagnostics["excluded_messages"],
            {
                "incomplete_assistant": 1,
                "input_budget": 2,
            },
        )
        self.assertEqual(context.diagnostics["input_budget_tokens"], 105)
        self.assertLessEqual(context.diagnostics["input_tokens_estimated"], 105)
        self.assertEqual(context.request.system_instructions, "Be concise.")
        self.assertEqual(context.request.max_output_tokens, 60)
        self.assertNotIn("Be concise.", str(context.diagnostics))

    def test_stale_smaller_window_reserves_output_before_assembling(self) -> None:
        model = self.detail.model.model_copy(update={"context_window": 130})
        detail = self.detail.model_copy(update={"model": model, "freshness": "stale"})
        code = Candidate("code", "user", "def hello(): return 42", True)
        context = assemble([self.current, code], self.configuration, detail)
        self.assertEqual(context.message_ids, ["current"])
        self.assertEqual(context.diagnostics["input_budget_tokens"], 70)
        self.assertEqual(context.diagnostics["metadata_freshness"], "stale")

    def test_unknown_model_obeys_local_budgets_and_message_bound(self) -> None:
        detail = ModelDetail(model=None, retrieved_at=None, freshness="unavailable")
        configuration = replace(
            self.configuration, parameters=InferenceParameters(max_output_tokens=5000)
        )
        history = [
            candidate
            for i in range(39)
            for candidate in (
                Candidate(f"a{i}", "assistant", "Answer", True),
                Candidate(f"u{i}", "user", "Request", True),
            )
        ] + [Candidate("dangling", "assistant", "Answer only", True)]
        context = assemble([self.current, *history], configuration, detail)
        self.assertEqual(context.request.max_output_tokens, FALLBACK_OUTPUT_TOKENS)
        self.assertEqual(context.diagnostics["input_budget_tokens"], FALLBACK_INPUT_TOKENS)
        self.assertEqual(len(context.message_ids), 39)
        self.assertEqual(context.message_ids[0], "u18")
        self.assertEqual(context.message_ids[-1], "current")
        self.assertEqual(context.diagnostics["excluded_messages"]["unpaired_assistant"], 1)

    def test_required_unicode_is_rejected_instead_of_truncated(self) -> None:
        current = replace(self.current, text="🧪" * 25)
        context = assemble([current], self.configuration, self.detail)
        self.assertIsNone(context.request)
        self.assertEqual(context.message_ids, [])
        self.assertGreater(context.diagnostics["required_input_tokens_estimated"], 105)
        self.assertIsNone(context.diagnostics["input_tokens_estimated"])
