"""Exercise durable chats through PostgreSQL and the authenticated API."""

import asyncio
import json
import os
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import BoundedSemaphore
from types import SimpleNamespace
from unittest.mock import PropertyMock, patch
from uuid import uuid4

from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, func, select, text, update
from sqlalchemy.exc import IntegrityError

from alembic import command
from src.config.llm import LLMSettings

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
    from src.api.models.chat_model import RunCreate
    from src.config.settings import Settings, get_settings
    from src.db.models import BranchResume, Chat, GenerationRun, Message, Resource, User
    from src.db.resource_id import new_resource_id, parse_resource_id
    from src.db.session import SessionLocal, engine
    from src.llm.fixtures import FIXTURES
    from src.services.chat_runs import admit_turn, recover_expired_runs
    from src.services.generation import stream_run
    from src.services.pat_service import create_pat


TEST_DSN = os.getenv("XENON_CHAT_TEST_DSN")
ROOT = Path(__file__).resolve().parents[1]
CHATS = "/api/v1/chats"


def turn(text: str = "Hello", leaf: str | None = None) -> dict:
    """Build a valid new-turn request."""
    return {"expected_leaf_id": leaf, "content": [{"type": "text", "text": text}]}


def events(response) -> list:
    """Read tagged SSE events from a completed test response."""
    result = []
    for frame in response.text.strip().split("\n\n"):
        if frame.startswith("event: "):
            event, data = frame.split("\ndata: ", 1)
            result.append((event.removeprefix("event: "), json.loads(data)))
    return result


@unittest.skipUnless(TEST_DSN, "Set XENON_CHAT_TEST_DSN to an isolated PostgreSQL database")
class ChatPostgresTests(unittest.TestCase):
    """Verify the real transaction, relationship, and generation boundaries."""

    @classmethod
    def setUpClass(cls) -> None:
        """Upgrade the disposable database through the existing migration head."""
        db = create_engine(TEST_DSN)
        cls.addClassCleanup(db.dispose)
        with patch.object(
            Settings, "database_url", new_callable=PropertyMock, return_value=TEST_DSN
        ):
            config = Config(str(ROOT / "alembic.ini"))
            config.set_main_option("script_location", str(ROOT / "alembic"))
            command.upgrade(config, "head")
        SessionLocal.configure(bind=db)
        cls.addClassCleanup(SessionLocal.configure, bind=engine)

    def setUp(self) -> None:
        """Provision real PAT identities in separate ownership scopes."""
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.addCleanup(app.dependency_overrides.clear)
        with SessionLocal.begin() as db:
            self.owner, self.subject, self.headers = self.user(db, "owner")
            self.other, _, self.other_headers = self.user(db, "other")
        self.addCleanup(self.delete_users)
        self.configure()

    def user(self, db, name: str) -> tuple[str, str, dict[str, str]]:
        """Create a disposable local user and PAT."""
        subject = str(uuid4())
        user = User(name=name, email=f"{subject}@example.invalid", keycloak_subject=subject)
        db.add(user)
        db.flush()
        _, token = create_pat(db, user.user_id, "tests", datetime.now(UTC) + timedelta(days=1))
        return user.user_id, subject, {"Authorization": "Bearer " + token}

    def delete_users(self) -> None:
        """Remove only test identities and their owned records."""
        with SessionLocal.begin() as db:
            db.execute(delete(User).where(User.user_id.in_([self.owner, self.other])))

    def configure(self, **overrides) -> None:
        """Provide deterministic provider settings for one case."""
        configuration = {
            "llm_provider": "mock",
            "mock_llm_fixture": "mixed",
            "mock_llm_ttft_ms": 0,
            "mock_llm_chunk_delay_ms": 0,
            "mock_llm_chunk_size": 7,
            "llm_checkpoint_seconds": 0.02,
        } | overrides
        llm = LLMSettings.model_validate(configuration)
        app.dependency_overrides[get_settings] = lambda: replace(get_settings(), llm=llm)

    def chat(self, title: str = "A new chat") -> str:
        """Create a chat using the fixture owner."""
        response = self.client.post(CHATS, headers=self.headers, json={"title": title})
        self.assertEqual(response.status_code, 201, response.text)
        self.assertEqual(response.headers["ETag"], '"1"')
        return response.json()["id"]

    def send(self, chat_id: str, key: str, body: dict | None = None):
        """Submit a turn with the given idempotency key."""
        return self.client.post(
            f"{CHATS}/{chat_id}/runs",
            headers=self.headers | {"Idempotency-Key": key},
            json=body if body is not None else turn(),
        )

    def history(self, chat_id: str, **params) -> dict:
        """Read the saved conversation path."""
        return (
            self.client.get(f"{CHATS}/{chat_id}/messages", headers=self.headers, params=params)
            .raise_for_status()
            .json()
        )

    def test_metadata_auth_and_hard_delete(self) -> None:
        """Use both auth flows and verify archive, revisions, and physical erasure."""
        first, second = self.chat("First"), self.chat("Second")
        page = self.client.get(CHATS, headers=self.headers, params={"limit": 1}).json()
        self.assertEqual([item["id"] for item in page["items"]], [second])
        next_page = self.client.get(
            CHATS, headers=self.headers, params={"cursor": page["next_cursor"]}
        )
        self.assertEqual([item["id"] for item in next_page.json()["items"]], [first])
        path = f"{CHATS}/{first}"
        self.assertEqual(self.client.get(path, headers=self.other_headers).status_code, 404)
        self.assertEqual(self.client.delete(path, headers=self.other_headers).status_code, 404)
        with patch(
            "src.api.public.deps.validate_access_token",
            return_value=SimpleNamespace(subject=self.subject),
        ):
            self.assertEqual(
                self.client.get(path, headers={"Authorization": "Bearer identity"}).status_code,
                200,
            )
        stale = self.client.patch(
            path, headers=self.headers | {"If-Match": '"0"'}, json={"title": "No"}
        )
        self.assertEqual(stale.status_code, 412)
        renamed = self.client.patch(
            path,
            headers=self.headers | {"If-Match": '"1"'},
            json={"title": "Renamed", "archived": True},
        )
        self.assertEqual(renamed.json()["title"], "Renamed")
        self.assertEqual(self.send(first, "archived").json()["code"], "chat_archived")
        archived = self.client.get(
            CHATS, headers=self.headers, params={"archive": "archived"}
        ).json()
        self.assertEqual([item["id"] for item in archived["items"]], [first])
        self.client.patch(
            path,
            headers=self.headers | {"If-Match": renamed.headers["ETag"]},
            json={"archived": False},
        ).raise_for_status()
        self.assertEqual(events(self.send(first, "run"))[-1][1]["status"], "completed")
        with SessionLocal.begin() as db:
            db.add(
                Message(
                    id=new_resource_id(),
                    chat_id=parse_resource_id("chat", first),
                    role="user",
                    content=[],
                    parent_message_id=None,
                )
            )
        self.assertEqual(self.client.delete(path, headers=self.headers).status_code, 204)
        self.assertEqual(self.client.get(path, headers=self.headers).status_code, 404)
        with SessionLocal() as db:
            target = parse_resource_id("chat", first)
            self.assertIsNone(db.get(Resource, target))
            self.assertIsNone(db.get(Chat, target))
            for model in (Message, GenerationRun):
                self.assertEqual(db.scalar(select(func.count()).where(model.chat_id == target)), 0)
        self.assertEqual(
            self.client.get(f"{CHATS}/{second}", headers=self.headers).status_code, 200
        )

    def test_stream_replay_context_and_history_cursor(self) -> None:
        """Keep the committed model result and reuse it after a lost response."""
        chat_id = self.chat()
        response = self.send(chat_id, "one")
        self.assertIn("text/event-stream", response.headers["Content-Type"])
        stream = events(response)
        accepted, terminal = stream[0][1], stream[-1][1]
        self.assertEqual(stream[0][0], "accepted")
        self.assertEqual(stream[-1][0], "terminal")
        self.assertEqual(terminal["status"], "completed")
        self.assertTrue(terminal["simulated_usage"])
        self.assertEqual(
            "".join(item["text"] for name, item in stream if name == "delta"), FIXTURES["mixed"]
        )
        replay = self.send(chat_id, "one")
        self.assertEqual(replay.json(), terminal)
        self.assertEqual(
            self.send(chat_id, "one", turn("Changed")).json()["code"], "idempotency_conflict"
        )
        self.assertEqual(self.send(chat_id, "stale").json()["code"], "stale_leaf")
        first_page = self.history(chat_id, limit=1)
        leaf = first_page["leaf_id"]
        self.assertEqual(first_page["items"][0]["content"][0]["text"], FIXTURES["mixed"])
        next_stream = events(self.send(chat_id, "two", turn("Follow up", leaf)))
        second = next_stream[0][1]
        first_user = self.history(chat_id, cursor=first_page["next_cursor"], limit=1)
        self.assertEqual(first_user["leaf_id"], leaf)
        self.assertEqual(first_user["items"][0]["id"], accepted["input_message_id"])
        with SessionLocal() as db:
            row = db.get_one(GenerationRun, parse_resource_id("run", second["id"]))
            self.assertEqual(
                row.context_message_ids,
                [accepted["input_message_id"], leaf, second["input_message_id"]],
            )
            self.assertNotIn("llm_generation_timeout_seconds", row.effective_config)
        self.assertEqual(
            self.client.get(
                f"{CHATS}/{chat_id}/runs/{second['id']}", headers=self.other_headers
            ).status_code,
            404,
        )

    def test_provider_scenarios_and_partial_output(self) -> None:
        """Persist completed empty or truncated results and all accepted failures."""
        for scenario, status, reason in [
            ("error_before", "failed", "provider_error"),
            ("rate_limit", "failed", "rate_limit"),
            ("empty", "completed", "stop"),
            ("truncated", "completed", "length"),
            ("timeout", "failed", "timeout"),
            ("error_midstream", "failed", "provider_error"),
        ]:
            with self.subTest(scenario=scenario):
                self.configure(mock_llm_scenario=scenario)
                chat_id = self.chat(scenario)
                stream = events(self.send(chat_id, scenario))
                self.assertEqual(stream[0][0], "accepted")
                result = stream[-1][1]
                self.assertEqual(result["status"], status)
                self.assertEqual(
                    result["finish_reason"] if status == "completed" else result["problem"]["code"],
                    reason,
                )
                saved = self.history(chat_id)["items"][-1]
                self.assertEqual(saved["run"], result)
                if scenario == "error_midstream":
                    self.assertTrue(saved["content"][0]["text"])
                    next_result = events(self.send(chat_id, "next", turn("Again", saved["id"])))[0][
                        1
                    ]
                    with SessionLocal() as db:
                        run = db.get_one(GenerationRun, parse_resource_id("run", next_result["id"]))
                        self.assertNotIn(saved["id"], run.context_message_ids)
                if scenario == "empty":
                    self.assertEqual(saved["content"], [])
        self.configure(llm_provider="disabled")
        disabled = self.chat()
        response = self.send(disabled, "disabled")
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.json()["code"], "provider_unavailable")
        self.assertEqual(self.history(disabled)["items"], [])

    def test_busy_cancellation_and_recovery(self) -> None:
        """Serialize simultaneous attempts and release interrupted runs."""
        chat_id = self.chat()
        self.configure(mock_llm_ttft_ms=600, mock_llm_chunk_delay_ms=20)
        path = f"{CHATS}/{chat_id}"
        with ThreadPoolExecutor(max_workers=2) as executor:
            ongoing = executor.submit(self.send, chat_id, "ongoing")
            deadline = time.monotonic() + 5
            while time.monotonic() < deadline:
                history = self.history(chat_id)
                if history["items"]:
                    current = history["items"][-1]["run"]
                    break
                time.sleep(0.01)
            else:
                self.fail("The first turn was never committed")
            self.assertEqual(self.send(chat_id, "overlap").json()["code"], "generation_active")
            self.assertEqual(self.client.delete(path, headers=self.headers).status_code, 409)
            cancel = path + "/runs/" + current["id"] + "/cancellation"
            response = self.client.put(cancel, headers=self.headers)
            self.assertTrue(response.json()["cancellation_requested"])
            terminal = events(ongoing.result(timeout=5))[-1][1]
            self.assertEqual(terminal["status"], "cancelled")
            self.assertEqual(self.client.put(cancel, headers=self.headers).json(), terminal)
        with SessionLocal.begin() as db:
            run = db.get_one(GenerationRun, parse_resource_id("run", terminal["id"]))
            run.status = "running"
            run.lease_expires_at = datetime.now(UTC) - timedelta(seconds=1)
            db.get_one(Message, run.output_message_id).content = [
                {"type": "markdown", "text": "Saved"}
            ]
        recover_expired_runs()
        saved = self.history(chat_id)["items"][-1]
        self.assertEqual(saved["run"]["status"], "interrupted")
        self.assertEqual(saved["content"][0]["text"], "Saved")
        self.configure(mock_llm_fixture="short")
        self.assertEqual(
            events(self.send(chat_id, "after", turn("Continue", saved["id"])))[-1][1]["status"],
            "completed",
        )

    def test_disconnect_and_same_chat_constraints(self) -> None:
        """Finalize a disconnected stream and reject cross-chat message relationships."""
        first, second = self.chat(), self.chat()
        configuration = LLMSettings(llm_provider="mock", mock_llm_ttft_ms=0)
        with SessionLocal.begin() as db:
            accepted, _ = admit_turn(
                db,
                self.owner,
                parse_resource_id("chat", first),
                RunCreate.model_validate(turn()),
                "disconnect",
                configuration,
            )

        async def disconnect() -> None:
            """Read one delta, then close the response transport."""
            stream = stream_run(accepted, configuration)
            self.assertTrue((await anext(stream)).startswith("event: accepted"))
            self.assertTrue((await anext(stream)).startswith("event: delta"))
            await stream.aclose()

        asyncio.run(disconnect())
        saved = self.history(first)["items"][-1]
        self.assertEqual(saved["run"]["status"], "cancelled")
        self.assertTrue(saved["content"][0]["text"])
        with self.assertRaises(IntegrityError), SessionLocal.begin() as db:
            db.add(
                Message(
                    id=new_resource_id(),
                    chat_id=parse_resource_id("chat", second),
                    role="user",
                    content=[],
                    parent_message_id=parse_resource_id("msg", saved["id"]),
                )
            )
        with self.assertRaises(IntegrityError), SessionLocal.begin() as db:
            db.execute(
                update(Chat)
                .where(Chat.id == parse_resource_id("chat", second))
                .values(leaf_id=parse_resource_id("msg", saved["id"]))
            )
        self.delete_users()
        with SessionLocal() as db:
            self.assertIsNone(db.get(Chat, parse_resource_id("chat", first)))
            self.assertIsNone(db.get(GenerationRun, parse_resource_id("run", accepted.id)))

    def test_validates_storage_input_and_preconditions(self) -> None:
        """Reject inputs PostgreSQL cannot store and require write preconditions."""
        invalid = self.client.post(CHATS, headers=self.headers, json={"title": "Null\0 byte"})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(invalid.headers["cache-control"], "no-store")
        self.assertEqual(invalid.json()["code"], "validation_error")
        chat_id = self.chat()
        run = self.send(chat_id, "invalid-text", turn("Null\0 byte"))
        self.assertEqual(run.status_code, 422)
        surrogate = self.client.post(
            f"{CHATS}/{chat_id}/runs",
            headers=self.headers
            | {"Idempotency-Key": "invalid-unicode", "Content-Type": "application/json"},
            content=b'{"expected_leaf_id":null,"content":[{"type":"text","text":"\\ud800"}]}',
        )
        self.assertEqual(surrogate.status_code, 422)
        self.assertEqual(self.history(chat_id)["items"], [])
        missing = self.client.patch(
            f"{CHATS}/{chat_id}", headers=self.headers, json={"title": "Changed"}
        )
        self.assertEqual(missing.status_code, 428)
        self.assertEqual(missing.json()["code"], "precondition_required")

    def test_execution_uses_saved_provider_and_deadline_leaves_partial_output(self) -> None:
        """Use the admitted configuration and leave socket sends outside the model timeout."""
        chat_id = self.chat()
        config = LLMSettings(
            llm_provider="mock",
            mock_llm_fixture="short",
            mock_llm_ttft_ms=0,
            mock_llm_chunk_delay_ms=1000,
        )
        with SessionLocal.begin() as db:
            accepted, _ = admit_turn(
                db,
                self.owner,
                parse_resource_id("chat", chat_id),
                RunCreate.model_validate(turn()),
                "saved-config",
                config,
            )

        async def slow_consumer() -> None:
            """Keep consuming after a stalled downstream write exceeds the deadline."""
            runtime = LLMSettings(llm_provider="disabled", llm_generation_timeout_seconds=0.4)
            stream = stream_run(accepted, runtime)
            self.assertTrue((await anext(stream)).startswith("event: accepted"))
            self.assertTrue((await anext(stream)).startswith("event: delta"))
            await asyncio.sleep(0.41)
            terminal = await anext(stream)
            self.assertTrue(terminal.startswith("event: terminal"))
            await stream.aclose()

        asyncio.run(slow_consumer())
        output = self.history(chat_id)["items"][-1]
        self.assertTrue(output["content"][0]["text"])
        self.assertEqual(output["run"]["status"], "failed")
        self.assertEqual(output["run"]["problem"]["code"], "timeout")

    def test_branch_versions_restore_last_viewed_nested_continuation(self) -> None:
        """Keep the older nested continuation selected across independent branch switches."""
        chat_id = self.chat()
        first = events(self.send(chat_id, "original"))[-1][1]
        a = first["output_message_id"]
        a_tail = events(self.send(chat_id, "a-tail", turn("A follow-up", a)))[-1][1]
        a_end = a_tail["output_message_id"]

        regenerate = {
            "operation": "regenerate",
            "target_message_id": a,
            "expected_leaf_id": a_end,
        }
        b = events(self.send(chat_id, "second", regenerate))[-1][1]
        self.assertEqual(b["input_message_id"], first["input_message_id"])
        self.assertEqual(self.send(chat_id, "second", regenerate).json(), b)
        b_id = b["output_message_id"]
        b_path = self.history(chat_id)["items"]
        self.assertEqual(len(b_path), 2)
        self.assertEqual(
            b_path[-1]["versions"],
            {"number": 2, "total": 2, "previous_id": a, "next_id": None},
        )
        with SessionLocal() as db:
            db_run = db.get_one(GenerationRun, parse_resource_id("run", b["id"]))
            self.assertEqual(db_run.context_message_ids, [first["input_message_id"]])

        tail = events(self.send(chat_id, "b-tail", turn("B follow-up", b_id)))[-1][1]
        older = tail["output_message_id"]
        with SessionLocal() as db:
            resume = db.scalar(
                select(BranchResume.leaf_id).where(
                    BranchResume.chat_id == parse_resource_id("chat", chat_id),
                    BranchResume.version_id == parse_resource_id("msg", b_id),
                )
            )
        self.assertEqual(resume, parse_resource_id("msg", older))
        new_tail = events(
            self.send(
                chat_id,
                "nested",
                {
                    "operation": "regenerate",
                    "target_message_id": older,
                    "expected_leaf_id": older,
                },
            )
        )[-1][1]["output_message_id"]
        selection = f"{CHATS}/{chat_id}/selection"

        def switch(version: str, expected: str) -> str:
            """Select a saved version and return the persisted leaf."""
            response = self.client.put(
                selection,
                headers=self.headers,
                json={"version_id": version, "expected_leaf_id": expected},
            )
            return str(response.raise_for_status().json()["leaf_id"])

        self.assertEqual(switch(older, new_tail), older)
        self.assertEqual(switch(a, older), a_end)
        self.assertEqual(switch(b_id, a_end), older)
        current = self.client.get(f"{CHATS}/{chat_id}", headers=self.headers).raise_for_status()
        replay = self.client.put(
            selection, headers=self.headers, json={"version_id": b_id, "expected_leaf_id": a_end}
        ).raise_for_status()
        self.assertEqual(replay.json(), current.json())
        self.assertEqual(replay.headers["etag"], current.headers["etag"])
        self.assertEqual(self.history(chat_id)["leaf_id"], older)
        stale = self.client.put(
            selection, headers=self.headers, json={"version_id": a, "expected_leaf_id": a_end}
        )
        self.assertEqual(stale.json()["code"], "stale_leaf")

        edit = {
            "operation": "edit",
            "target_message_id": first["input_message_id"],
            **turn("Edited first prompt", older),
        }
        updated = events(self.send(chat_id, "edit-root", edit))[-1][1]
        edited = self.history(chat_id)["items"]
        self.assertEqual(len(edited), 2)
        self.assertEqual(edited[0]["content"][0]["text"], "Edited first prompt")
        self.assertIsNone(edited[0]["parent_message_id"])
        self.assertEqual(edited[0]["versions"]["previous_id"], first["input_message_id"])
        self.assertEqual(switch(first["input_message_id"], updated["output_message_id"]), older)
        self.assertEqual(
            self.history(chat_id, leaf_id=a_end)["items"][-2]["content"][0]["text"], "A follow-up"
        )
        self.assertEqual(switch(a, older), a_end)
        with SessionLocal.begin() as db:
            db.execute(
                delete(BranchResume).where(
                    BranchResume.chat_id == parse_resource_id("chat", chat_id),
                    BranchResume.version_id == parse_resource_id("msg", b_id),
                )
            )
        self.assertEqual(switch(b_id, a_end), new_tail)
        with SessionLocal() as db:
            self.assertGreater(db.scalar(select(func.count()).select_from(BranchResume)), 0)
        response = self.client.delete(f"{CHATS}/{chat_id}", headers=self.headers)
        self.assertEqual(response.status_code, 204, response.text)
        with SessionLocal() as db:
            self.assertEqual(
                db.scalar(
                    select(func.count()).where(
                        BranchResume.chat_id == parse_resource_id("chat", chat_id)
                    )
                ),
                0,
            )

    def test_branch_writes_reject_off_path_foreign_and_busy_targets(self) -> None:
        """Apply existing ownership and active-run restrictions to branch writes."""
        chat_id, other_chat = self.chat(), self.chat()
        initial = events(self.send(chat_id, "original"))[-1][1]
        foreign = events(self.send(other_chat, "foreign"))[-1][1]
        selected = initial["output_message_id"]
        regenerate = {
            "operation": "regenerate",
            "target_message_id": foreign["output_message_id"],
            "expected_leaf_id": selected,
        }
        self.assertEqual(self.send(chat_id, "foreign-target", regenerate).status_code, 404)
        wrong_role = {**regenerate, "target_message_id": initial["input_message_id"]}
        self.assertEqual(
            self.send(chat_id, "wrong-role", wrong_role).json()["code"], "invalid_turn_target"
        )
        regenerate["target_message_id"] = selected
        latest = events(self.send(chat_id, "alternative", regenerate))[-1][1]["output_message_id"]
        off_path = self.send(chat_id, "off-path", {**regenerate, "expected_leaf_id": latest})
        self.assertEqual(off_path.json()["code"], "invalid_turn_target")
        path = f"{CHATS}/{chat_id}/selection"
        body = {"version_id": selected, "expected_leaf_id": latest}
        self.assertEqual(
            self.client.put(path, headers=self.other_headers, json=body).status_code, 404
        )
        with SessionLocal.begin() as db:
            accepted, _ = admit_turn(
                db,
                self.owner,
                parse_resource_id("chat", chat_id),
                RunCreate.model_validate(turn("Wait", latest)),
                "busy-branch",
                LLMSettings(llm_provider="mock"),
            )
        busy = self.client.put(
            path,
            headers=self.headers,
            json={**body, "expected_leaf_id": accepted.output_message_id},
        )
        self.assertEqual(busy.json()["code"], "generation_active")
        self.delete_users()
        with SessionLocal() as db:
            self.assertEqual(
                db.scalar(
                    select(func.count()).where(
                        BranchResume.chat_id == parse_resource_id("chat", chat_id)
                    )
                ),
                0,
            )

    def test_search_preview_paginates_a_saved_branch_and_keeps_the_active_leaf(self) -> None:
        """Find archived, historical messages without changing the conversation."""
        chat_id = self.chat("Museum tickets")
        first = events(self.send(chat_id, "search-start", turn("Museum tickets for Rome")))[-1][1]
        old_leaf = first["output_message_id"]
        for index in range(4):
            old_leaf = events(
                self.send(chat_id, f"follow-{index}", turn(f"Follow-up {index}", old_leaf))
            )[-1][1]["output_message_id"]
        alternate = events(
            self.send(
                chat_id,
                "edited-search",
                {
                    **turn("Travel in Paris", old_leaf),
                    "operation": "edit",
                    "target_message_id": first["input_message_id"],
                },
            )
        )[-1][1]["output_message_id"]
        search_path = CHATS + "/search"
        query = {"q": "museum tickets", "limit": 1}
        result = self.client.get(search_path, headers=self.headers, params=query).raise_for_status()
        result_page = result.json()
        older = (
            self.client.get(
                search_path,
                headers=self.headers,
                params={**query, "cursor": result_page["next_cursor"]},
            )
            .raise_for_status()
            .json()
        )
        hits = result_page["items"] + older["items"]
        message_hit = next(hit for hit in hits if hit["message_id"])
        self.assertEqual(message_hit["message_id"], first["input_message_id"])
        self.assertIn("Museum tickets", message_hit["snippet"])
        self.assertEqual(sum(hit["message_id"] is None for hit in hits), 1)
        self.assertEqual(
            self.client.get(search_path, headers=self.other_headers, params=query).json()["items"],
            [],
        )
        endpoint = f"{CHATS}/{chat_id}/search-preview"
        params = {"message_id": message_hit["message_id"], "limit": 2}
        detail = (
            self.client.get(endpoint, headers=self.headers, params=params).raise_for_status().json()
        )
        self.assertEqual(detail["chat"]["leaf_id"], alternate)
        self.assertEqual(detail["history"]["leaf_id"], old_leaf)
        self.assertEqual(detail["history"]["items"][0]["id"], first["input_message_id"])
        self.assertIsNotNone(detail["history"]["newer_cursor"])
        later = (
            self.client.get(
                endpoint,
                headers=self.headers,
                params={
                    **params,
                    "cursor": detail["history"]["newer_cursor"],
                },
            )
            .raise_for_status()
            .json()
        )
        self.assertEqual(later["history"]["leaf_id"], old_leaf)
        self.assertNotEqual(later["history"]["items"], detail["history"]["items"])

        self.assertEqual(self.history(chat_id)["leaf_id"], alternate)
        self.assertEqual(
            self.client.get(endpoint, headers=self.other_headers, params=params).status_code, 404
        )

        body = {
            "leaf_id": old_leaf,
            "match_id": params["message_id"],
            "expected_leaf_id": alternate,
        }
        invalid = self.client.put(
            endpoint, headers=self.headers, json={**body, "leaf_id": alternate}
        )
        self.assertEqual(invalid.status_code, 404)
        stale = self.client.put(
            endpoint, headers=self.headers, json={**body, "expected_leaf_id": old_leaf}
        )
        self.assertEqual(stale.json()["code"], "stale_leaf")
        self.assertEqual(
            self.client.put(endpoint, headers=self.headers, json=body).json()["leaf_id"], old_leaf
        )

        chat_path = f"{CHATS}/{chat_id}"
        profile = self.client.get(chat_path, headers=self.headers)
        archived = self.client.patch(
            chat_path,
            headers={**self.headers, "If-Match": profile.headers["etag"]},
            json={"archived": True, "title": "Renamed"},
        )
        self.assertEqual(archived.status_code, 200)
        self.assertEqual(
            self.client.get(search_path, headers=self.headers, params=query).json()["items"], []
        )
        included = (
            self.client.get(
                search_path, headers=self.headers, params={**query, "include_archived": True}
            )
            .raise_for_status()
            .json()["items"]
        )
        self.assertEqual(len(included), 1)
        self.assertEqual(included[0]["message_id"], params["message_id"])
        self.assertTrue(included[0]["archived"])
        self.assertEqual(self.client.delete(chat_path, headers=self.headers).status_code, 204)
        self.assertEqual(
            self.client.get(endpoint, headers=self.headers, params=params).status_code, 404
        )
        self.assertEqual(
            self.client.get(
                search_path, headers=self.headers, params={**query, "include_archived": True}
            ).json()["items"],
            [],
        )

    def test_preview_during_generation_does_not_change_the_run(self) -> None:
        """Allow reading during an active run and guard Continue."""
        chat_id = self.chat()
        with SessionLocal.begin() as db:
            accepted, _ = admit_turn(
                db,
                self.owner,
                parse_resource_id("chat", chat_id),
                RunCreate.model_validate(turn("Searchable pending input")),
                "preview-active",
                LLMSettings(llm_provider="mock"),
            )
        path = f"{CHATS}/{chat_id}/search-preview"
        result = (
            self.client.get(
                path,
                headers=self.headers,
                params={
                    "message_id": accepted.input_message_id,
                },
            )
            .raise_for_status()
            .json()
        )
        self.assertEqual(result["history"]["items"][-1]["run"]["status"], "pending")
        rejected = self.client.put(
            path,
            headers=self.headers,
            json={
                "leaf_id": accepted.output_message_id,
                "match_id": accepted.input_message_id,
                "expected_leaf_id": accepted.output_message_id,
            },
        )
        self.assertEqual(rejected.json()["code"], "generation_active")

    def test_search_applies_rank_and_request_budgets(self) -> None:
        """Limit candidate ranking, terms, response sizes, and concurrent requests."""
        chat_id = self.chat("Museum tickets")
        events(self.send(chat_id, "budget-message", turn("Museum tickets for Rome")))
        path = CHATS + "/search"
        with patch("src.services.chat_search.SEARCH_MAX_CANDIDATES", 1):
            broad = self.client.get(path, headers=self.headers, params={"q": "museum"})
        self.assertEqual(broad.status_code, 422)
        self.assertEqual(broad.json()["code"], "search_too_broad")

        too_many_terms = self.client.get(
            path, headers=self.headers, params={"q": " ".join(str(i) for i in range(13))}
        )
        self.assertEqual(too_many_terms.json()["code"], "search_term_limit")
        large_page = self.client.get(
            path, headers=self.headers, params={"q": "museum", "limit": 26}
        )
        self.assertEqual(large_page.status_code, 422)
        preview = self.client.get(
            f"{CHATS}/{chat_id}/search-preview",
            headers=self.headers,
            params={"message_id": self.history(chat_id)["items"][0]["id"], "limit": 51},
        )
        self.assertEqual(preview.status_code, 422)

        slots = BoundedSemaphore(1)
        with slots, patch("src.services.chat_search.search_slots", slots):
            busy = self.client.get(path, headers=self.headers, params={"q": "museum"})
        self.assertEqual(busy.status_code, 429)
        self.assertEqual(busy.json()["code"], "search_busy")
        self.assertEqual(
            self.client.get(path, headers=self.headers, params={"q": "museum"}).status_code, 200
        )

    def test_search_statement_timeout_releases_transaction_and_slot(self) -> None:
        """Report a real PostgreSQL timeout and let the next query run."""
        from src.services.chat_search import SearchTimeout, search_budget

        with SessionLocal() as db:
            with patch("src.services.chat_search.SEARCH_STATEMENT_TIMEOUT_MS", 25):
                with self.assertRaises(SearchTimeout), search_budget(db):
                    db.execute(text("SELECT pg_sleep(0.1)"))
            with search_budget(db):
                self.assertEqual(db.scalar(text("SELECT 1")), 1)
