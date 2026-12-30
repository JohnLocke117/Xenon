"""Exercise durable chats through PostgreSQL and the authenticated API."""

import asyncio
import base64
import json
import os
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from threading import BoundedSemaphore, Event
from types import SimpleNamespace
from unittest.mock import PropertyMock, patch
from uuid import uuid4

import httpx
from alembic.config import Config
from fastapi.testclient import TestClient
from pydantic import SecretStr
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
    },
):
    from main import app
    from src.api.models.chat_model import RunCreate
    from src.api.models.llm_model import ConfigurationCreate
    from src.config.settings import Settings, get_settings
    from src.db.models import (
        BranchResume,
        Chat,
        GenerationRun,
        LLMConfiguration,
        LLMCredential,
        Message,
        Resource,
        User,
    )
    from src.db.resource_id import new_resource_id, parse_resource_id
    from src.db.session import SessionLocal, engine
    from src.llm.fixtures import FIXTURES
    from src.llm.metadata import ModelDetail, ModelMetadata
    from src.services.chat_runs import admit_turn, recover_expired_runs
    from src.services.generation import stream_run
    from src.services.llm_configurations import ConfigurationService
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
            "mock_llm_fixture": "mixed",
            "mock_llm_ttft_ms": 0,
            "mock_llm_chunk_delay_ms": 0,
            "mock_llm_chunk_size": 7,
            "llm_checkpoint_seconds": 0.02,
        } | overrides
        llm = LLMSettings.model_validate(configuration)
        self.settings = replace(get_settings(), llm=llm)
        app.dependency_overrides[get_settings] = lambda: self.settings
        with SessionLocal.begin() as db:
            service = ConfigurationService(db, self.owner, self.settings)
            active = service.repository.active()
            if active is None:
                config = service.create(
                    ConfigurationCreate(name="Test mock", provider="mock", model="mock")
                )
                service.set_active(config.id)
            else:
                active.provider_settings = {
                    key: value
                    for key, value in llm.model_dump().items()
                    if key.startswith("mock_llm_")
                }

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

    def test_configuration_lifecycle_and_stream_activation_guard(self) -> None:
        """A PAT can chat, while only Keycloak can manage the selected configuration."""
        llm = "/api/v1/llm"
        owner = {"Authorization": "Bearer keycloak-fixture"}
        new_mock = {"name": "Second mock", "provider": "mock", "model": "mock"}
        self.assertEqual(
            self.client.post(
                f"{llm}/configurations", headers=self.headers, json=new_mock
            ).status_code,
            401,
        )
        with patch(
            "src.api.public.deps.validate_access_token",
            return_value=SimpleNamespace(subject=self.subject),
        ):
            configs = self.client.get(f"{llm}/configurations", headers=owner).json()
            first = configs[0]["id"]
            active = f"{llm}/active"
            created = self.client.post(f"{llm}/configurations", headers=owner, json=new_mock)
            self.assertEqual(created.status_code, 201, created.text)
            second = created.json()["id"]
            detail = f"{llm}/configurations/{second}"
            self.assertEqual(self.client.get(detail, headers=self.other_headers).status_code, 404)
            self.assertEqual(
                self.client.get(active, headers=owner).json()["configuration"]["id"], first
            )
            updated = self.client.patch(
                detail, headers=owner, json={"name": "Renamed mock", "model": "mock", "version": 1}
            )
            self.assertEqual(updated.json()["version"], 2)
            self.assertEqual(
                self.client.patch(
                    detail, headers=owner, json={"name": "Stale", "model": "mock", "version": 1}
                ).status_code,
                409,
            )

            chat = self.chat()
            with SessionLocal.begin() as db:
                accepted, context = admit_turn(
                    db,
                    self.owner,
                    parse_resource_id("chat", chat),
                    RunCreate.model_validate(turn()),
                    "llm-guard",
                    self.settings,
                )
            self.assertEqual(accepted.configuration_id, first)
            self.assertTrue(self.client.get(active, headers=owner).json()["switching_blocked"])
            for target in (second, None):
                blocked = self.client.put(active, headers=owner, json={"configuration_id": target})
                self.assertEqual(blocked.json()["code"], "inference_in_progress")
            self.assertEqual(
                self.client.put(
                    active, headers=owner, json={"configuration_id": second}
                ).status_code,
                409,
            )

            async def finish() -> None:
                events = [event async for event in stream_run(accepted, self.settings.llm, context)]
                self.assertIn('"status": "completed"', events[-1])

            asyncio.run(finish())
            self.assertEqual(
                self.client.put(active, headers=owner, json={"configuration_id": second}).json()[
                    "configuration"
                ]["id"],
                second,
            )
            self.assertEqual(
                self.client.delete(detail, headers=owner).json()["code"], "configuration_active"
            )
            terminal = events(self.send(self.chat(), "second-config"))[-1][1]
            self.assertEqual(terminal["configuration_id"], second)
            self.assertEqual(terminal["configuration_version"], 2)
            self.assertFalse(self.client.get(active, headers=owner).json()["switching_blocked"])
            self.client.put(
                active, headers=owner, json={"configuration_id": None}
            ).raise_for_status()
            self.assertEqual(self.client.delete(detail, headers=owner).status_code, 204)

    def test_activation_and_admission_share_the_owner_lock(self) -> None:
        """Resolve the newly activated configuration once its transaction commits."""
        chat = parse_resource_id("chat", self.chat())
        with SessionLocal.begin() as db:
            next_config = ConfigurationService(db, self.owner, self.settings).create(
                ConfigurationCreate(name="Alternate mock", provider="mock", model="mock")
            )
        started = Event()

        def admit() -> str | None:
            with SessionLocal.begin() as db:
                started.set()
                run, _ = admit_turn(
                    db,
                    self.owner,
                    chat,
                    RunCreate.model_validate(turn()),
                    "activation-race",
                    self.settings,
                )
                return run.configuration_id

        with ThreadPoolExecutor(max_workers=1) as worker:
            with SessionLocal.begin() as db:
                ConfigurationService(db, self.owner, self.settings).set_active(next_config.id)
                job = worker.submit(admit)
                self.assertTrue(started.wait(3))
                self.assertFalse(job.done())
            self.assertEqual(job.result(timeout=3), next_config.id)

    def test_openrouter_credentials_and_provenance(self) -> None:
        """Persist an encrypted key, replace it for later runs and reject tampering."""
        llm = "/api/v1/llm"
        mock_key = "fixture-openrouter-alpha"
        second_key = "fixture-openrouter-beta"
        encoded = SecretStr(base64.b64encode(b"1" * 32).decode())
        self.settings = replace(
            self.settings,
            secrets=self.settings.secrets.model_copy(update={"LLM_CREDENTIAL_KEY": encoded}),
        )
        owner = {"Authorization": "Bearer keycloak-fixture"}
        body = {
            "name": "External",
            "provider": "openrouter",
            "model": "vendor/custom",
            "api_key": mock_key,
        }
        with (
            patch(
                "src.api.public.deps.validate_access_token",
                return_value=SimpleNamespace(subject=self.subject),
            ),
            self.assertLogs("src.exceptions.handlers", level="WARNING") as messages,
        ):
            response = self.client.post(f"{llm}/configurations", headers=owner, json=body)
            self.assertEqual(response.status_code, 201, response.text)
            self.assertNotIn(mock_key, response.text)
            config_id = response.json()["id"]
            self.client.put(
                f"{llm}/active", headers=owner, json={"configuration_id": config_id}
            ).raise_for_status()
            detail = f"{llm}/configurations/{config_id}"
            with SessionLocal() as db:
                credential = db.get_one(
                    LLMConfiguration, parse_resource_id("llmc", config_id)
                ).credential_id
                ciphertext = db.scalar(
                    select(LLMCredential.ciphertext).where(LLMCredential.id == credential)
                )
                self.assertNotIn(mock_key.encode(), ciphertext)

            with patch("src.api.public.routers.llm.test_connection") as check:
                result = self.client.post(
                    f"{llm}/test-connection",
                    headers=owner,
                    json={"configuration_id": config_id, "provider": "openrouter"},
                )
                self.assertEqual(result.json(), {"authenticated": True})
                self.assertEqual(check.call_args.args[0].get_secret_value(), mock_key)

            with SessionLocal.begin() as db:
                run, context = admit_turn(
                    db,
                    self.owner,
                    parse_resource_id("chat", self.chat()),
                    RunCreate.model_validate(turn()),
                    "original-key",
                    self.settings,
                )
            self.assertEqual(run.credential_version, 1)
            self.assertEqual(
                self.client.put(
                    f"{detail}/credential", headers=owner, json={"api_key": second_key}
                ).status_code,
                200,
            )
            self.assertEqual(context.key.get_secret_value(), mock_key)
            with SessionLocal.begin() as db:
                later, next_context = admit_turn(
                    db,
                    self.owner,
                    parse_resource_id("chat", self.chat()),
                    RunCreate.model_validate(turn()),
                    "replacement-key",
                    self.settings,
                )
            self.assertEqual(later.credential_version, 2)
            self.assertEqual(next_context.key.get_secret_value(), second_key)

            def stream_response(request: httpx.Request) -> httpx.Response:
                self.assertEqual(request.headers["Authorization"], "Bearer " + second_key)
                self.assertEqual(json.loads(request.content)["max_tokens"], 512)
                return httpx.Response(
                    200,
                    text=(
                        'data: {"model":"vendor/served","choices":[{"delta":{"content":"hi"}}]}\n\n'
                        'data: {"choices":[{"finish_reason":"stop"}],"usage":'
                        '{"prompt_tokens":3,"completion_tokens":1,"cost":0.000123}}\n\n'
                        "data: [DONE]\n\n"
                    ),
                )

            transport = httpx.MockTransport(stream_response)
            with (
                patch(
                    "src.llm.openrouter.httpx.AsyncClient",
                    return_value=httpx.AsyncClient(transport=transport),
                ),
                patch(
                    "src.services.generation.metadata.model",
                    return_value=ModelDetail(
                        model=ModelMetadata(
                            provider="openrouter",
                            id="vendor/custom",
                            name="Fixture",
                            context_window=8192,
                            max_output_tokens=512,
                        ),
                        freshness="fresh",
                        retrieved_at=datetime.now(UTC),
                    ),
                ) as catalog,
            ):
                completion = events(self.send(self.chat(), "openrouter-stream"))[-1][1]
            self.assertEqual(catalog.call_args.args[:2], ("openrouter", "vendor/custom"))
            self.assertEqual(completion["actual_model"], "vendor/served")
            self.assertEqual(completion["input_tokens"], 3)
            self.assertEqual(completion["cost_usd"], 0.000123)
            self.assertEqual(completion["status"], "completed")
            original_secrets = self.settings.secrets
            for wrong_key in (
                None,
                SecretStr("!" * 44),
                SecretStr(base64.b64encode(b"2" * 32).decode()),
            ):
                self.settings = replace(
                    self.settings,
                    secrets=original_secrets.model_copy(update={"LLM_CREDENTIAL_KEY": wrong_key}),
                )
                self.assertEqual(
                    self.send(self.chat(), "wrong-key").json()["code"], "credential_unavailable"
                )
            self.settings = replace(self.settings, secrets=original_secrets)
            result = self.client.post(
                f"{llm}/configurations", headers=owner, json={**body, mock_key: "extra"}
            )
            self.assertEqual(result.status_code, 422)
            self.assertNotIn(mock_key, result.text)
            with SessionLocal.begin() as db:
                db.execute(
                    update(LLMCredential)
                    .where(LLMCredential.id == credential)
                    .values(ciphertext=b"tampered")
                )
            error = self.send(self.chat(), "tampered")
            self.assertEqual(error.json()["code"], "credential_unavailable")
            self.assertNotIn(second_key, error.text)
        self.assertNotIn(mock_key, " ".join(messages.output))
        self.assertNotIn(second_key, " ".join(messages.output))

    def test_instructions_are_isolated_and_snapshotted_at_admission(self) -> None:
        path = "/api/v1/llm/instructions"
        login = {"Authorization": "Bearer keycloak-fixture"}
        instructions = "Use short examples."
        chat_id = self.chat()
        chat_key = parse_resource_id("chat", chat_id)
        body = RunCreate.model_validate(turn())
        self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(
            self.client.put(
                path,
                headers=self.headers,
                json={
                    "instructions": instructions,
                },
            ).status_code,
            401,
        )
        with patch(
            "src.api.public.deps.validate_access_token",
            return_value=SimpleNamespace(subject=self.subject),
        ):
            self.assertEqual(
                self.client.put(path, headers=login, json={"instructions": instructions}).json(),
                {"instructions": instructions},
            )
            self.assertEqual(
                self.client.put(
                    path,
                    headers=login,
                    json={
                        "instructions": "a" * 4001,
                    },
                ).status_code,
                422,
            )
            with SessionLocal.begin() as db:
                accepted, config = admit_turn(
                    db, self.owner, chat_key, body, "instruction-run", self.settings
                )
            self.assertEqual(
                self.client.put(path, headers=login, json={"instructions": "  "}).json(),
                {"instructions": None},
            )
        with SessionLocal() as db:
            self.assertIsNone(db.get_one(User, self.other).custom_instructions)
            pending = db.get_one(GenerationRun, parse_resource_id("run", accepted.id))
            self.assertIsNone(pending.context_metadata)
        self.assertEqual(config.system_instructions, instructions)

        async def complete() -> str:
            frames = [frame async for frame in stream_run(accepted, self.settings.llm, config)]
            return "".join(frames)

        stream = asyncio.run(complete())
        self.assertNotIn(instructions, stream)
        replay = self.send(chat_id, "instruction-run").json()
        self.assertEqual(replay["id"], accepted.id)
        self.assertEqual(replay["input_tokens"], 2 + (len(instructions) + 3) // 4)
        with SessionLocal() as db:
            saved = db.get_one(GenerationRun, parse_resource_id("run", accepted.id))
            self.assertEqual(saved.context_metadata["instruction_sources"], ["account"])
            self.assertNotIn(instructions, json.dumps(saved.context_metadata))

    def test_over_budget_turn_has_terminal_problem_and_no_provider_call(self) -> None:
        chat_id = self.chat()
        with patch("src.services.generation.load_provider") as provider:
            response = self.send(chat_id, "oversized", turn("🧪" * 9000))
        provider.assert_not_called()
        accepted, terminal = (frame[1] for frame in events(response))
        self.assertEqual(terminal["status"], "failed")
        self.assertEqual(terminal["problem"]["code"], "context_budget_exceeded")
        with SessionLocal() as db:
            saved = db.get_one(GenerationRun, parse_resource_id("run", accepted["id"]))
            self.assertEqual(saved.context_message_ids, [])
            self.assertGreater(
                saved.context_metadata["required_input_tokens_estimated"],
                saved.context_metadata["input_budget_tokens"],
            )

    def test_project_crud_scopes_conversations_and_preserves_chat_on_delete(self) -> None:
        projects = "/api/v1/projects"
        created = self.client.post(
            projects,
            headers=self.headers,
            json={"name": "  Research  ", "instructions": " Use citations. "},
        )
        self.assertEqual(created.status_code, 201, created.text)
        project = created.json()
        project_id = project["id"]
        path = f"{projects}/{project_id}"
        self.assertEqual(created.headers["location"], path)
        self.assertEqual(project["name"], "Research")
        self.assertEqual(project["instructions"], "Use citations.")
        self.assertEqual(self.client.get(path).status_code, 401)
        self.assertEqual(self.client.get(path, headers=self.other_headers).status_code, 404)
        self.assertEqual(
            self.client.patch(path, headers=self.other_headers, json={"name": "Other"}).status_code,
            404,
        )
        self.assertEqual(self.client.delete(path, headers=self.other_headers).status_code, 404)
        self.assertEqual(self.client.get(projects, headers=self.other_headers).json()["items"], [])
        other_project = (
            self.client.post(projects, headers=self.headers, json={"name": "Planning"})
            .raise_for_status()
            .json()
        )
        page = self.client.get(projects, headers=self.headers, params={"limit": 1}).json()
        self.assertEqual(page["items"], [{"id": other_project["id"], "name": "Planning"}])
        page = self.client.get(
            projects, headers=self.headers, params={"cursor": page["next_cursor"]}
        ).json()
        self.assertEqual(page["items"], [{"id": project_id, "name": "Research"}])
        renamed = (
            self.client.patch(
                path, headers=self.headers, json={"name": "Sources", "instructions": None}
            )
            .raise_for_status()
            .json()
        )
        self.assertEqual((renamed["name"], renamed["instructions"]), ("Sources", None))

        self.assertEqual(
            self.client.post(
                CHATS, headers=self.other_headers, json={"project_id": project_id}
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.get(
                CHATS, headers=self.other_headers, params={"project_id": project_id}
            ).status_code,
            404,
        )
        chat_id = self.chat("Saved conversation")
        run = events(self.send(chat_id, "before-move"))[-1][1]
        history = self.history(chat_id)
        chat_path = f"{CHATS}/{chat_id}"
        prior = self.client.get(chat_path, headers=self.headers)
        self.assertIsNone(prior.json()["project_id"])
        moved = self.client.patch(
            chat_path,
            headers=self.headers | {"If-Match": prior.headers["etag"]},
            json={"project_id": project_id},
        ).raise_for_status()
        self.assertEqual(moved.json()["project_id"], project_id)
        self.assertEqual(
            self.client.patch(
                chat_path,
                headers=self.headers | {"If-Match": prior.headers["etag"]},
                json={"project_id": None},
            ).status_code,
            412,
        )
        scoped = (
            self.client.get(CHATS, headers=self.headers, params={"project_id": project_id})
            .raise_for_status()
            .json()
        )
        self.assertEqual([chat["id"] for chat in scoped["items"]], [chat_id])
        self.assertEqual(self.history(chat_id), history)

        self.assertEqual(self.client.delete(path, headers=self.headers).status_code, 204)
        after = self.client.get(chat_path, headers=self.headers).raise_for_status()
        self.assertIsNone(after.json()["project_id"])
        self.assertEqual(after.json()["revision"], moved.json()["revision"] + 1)
        self.assertEqual(self.history(chat_id), history)
        self.assertEqual(
            self.client.get(f"{chat_path}/runs/{run['id']}", headers=self.headers)
            .raise_for_status()
            .json(),
            run,
        )

    def test_project_instructions_are_snapshotted_and_redacted(self) -> None:
        project = (
            self.client.post(
                "/api/v1/projects",
                headers=self.headers,
                json={"name": "Research", "instructions": "Original project instructions."},
            )
            .raise_for_status()
            .json()
        )
        project_id = project["id"]
        with SessionLocal.begin() as db:
            db.get_one(User, self.owner).custom_instructions = "Account defaults."
        chat = (
            self.client.post(CHATS, headers=self.headers, json={"project_id": project_id})
            .raise_for_status()
            .json()
        )
        with SessionLocal.begin() as db:
            accepted, config = admit_turn(
                db,
                self.owner,
                parse_resource_id("chat", chat["id"]),
                RunCreate.model_validate(turn()),
                "project-snapshot",
                self.settings,
            )
        self.client.patch(
            f"/api/v1/projects/{project_id}",
            headers=self.headers,
            json={"instructions": "Replacement project instructions."},
        ).raise_for_status()
        self.client.delete(
            f"/api/v1/projects/{project_id}", headers=self.headers
        ).raise_for_status()
        self.assertEqual(config.project_instructions, "Original project instructions.")
        self.assertEqual(config.system_instructions, "Account defaults.")

        async def finish() -> str:
            return "".join(
                [event async for event in stream_run(accepted, self.settings.llm, config)]
            )

        stream = asyncio.run(finish())
        self.assertIn('"status": "completed"', stream)
        self.assertNotIn("Original project instructions.", stream)
        replay = self.send(chat["id"], "project-snapshot").raise_for_status().json()
        self.assertEqual(replay["id"], accepted.id)
        later = events(
            self.send(chat["id"], "next", turn("Continue", replay["output_message_id"]))
        )[-1][1]
        self.assertEqual(later["configuration_id"], replay["configuration_id"])
        with SessionLocal() as db:
            record = db.get_one(GenerationRun, parse_resource_id("run", accepted.id))
            self.assertEqual(record.context_metadata["instruction_sources"], ["account", "project"])
            self.assertEqual(record.context_metadata["project_id"], project_id)
            self.assertNotIn("Original project instructions.", json.dumps(record.context_metadata))
            record = db.get_one(GenerationRun, parse_resource_id("run", later["id"]))
            self.assertEqual(record.context_metadata["instruction_sources"], ["account"])
            self.assertIsNone(record.context_metadata["project_id"])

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
        with SessionLocal.begin() as db:
            ConfigurationService(db, self.owner, self.settings).set_active(None)
        disabled = self.chat()
        response = self.send(disabled, "disabled")
        self.assertEqual(response.status_code, 409)
        self.assertEqual(response.json()["code"], "active_configuration_required")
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
        with SessionLocal.begin() as db:
            accepted, context = admit_turn(
                db,
                self.owner,
                parse_resource_id("chat", first),
                RunCreate.model_validate(turn()),
                "disconnect",
                self.settings,
            )

        async def disconnect() -> None:
            """Read one delta, then close the response transport."""
            stream = stream_run(accepted, self.settings.llm, context)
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
        self.configure(
            mock_llm_fixture="short",
            mock_llm_ttft_ms=0,
            mock_llm_chunk_delay_ms=1000,
        )
        with SessionLocal.begin() as db:
            accepted, context = admit_turn(
                db,
                self.owner,
                parse_resource_id("chat", chat_id),
                RunCreate.model_validate(turn()),
                "saved-config",
                self.settings,
            )
        self.configure(mock_llm_fixture="mixed")

        async def slow_consumer() -> None:
            """Keep consuming after a stalled downstream write exceeds the deadline."""
            runtime = LLMSettings(llm_generation_timeout_seconds=0.4)
            stream = stream_run(accepted, runtime, context)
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
                self.settings,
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

        active_chat_id = self.chat("Museum tickets")
        archive_query = {"q": "museum tickets", "limit": 10}
        archived_only = (
            self.client.get(
                search_path, headers=self.headers, params={**archive_query, "archive": "archived"}
            )
            .raise_for_status()
            .json()["items"]
        )
        self.assertEqual({hit["chat_id"] for hit in archived_only}, {chat_id})
        all_chats = (
            self.client.get(
                search_path,
                headers=self.headers,
                params={**archive_query, "include_archived": True},
            )
            .raise_for_status()
            .json()["items"]
        )
        self.assertEqual({hit["chat_id"] for hit in all_chats}, {chat_id, active_chat_id})
        self.assertEqual(
            self.client.delete(f"{CHATS}/{active_chat_id}", headers=self.headers).status_code, 204
        )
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
                self.settings,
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

    def test_search_prefix_matches_titles_and_messages(self) -> None:
        """Find partial words at the start of indexed title and message terms."""
        title_chat = self.chat("Project kickoff")
        message_chat = self.chat("Meeting transcript")
        self.chat("Reproject images")
        run = events(self.send(message_chat, "prefix-message", turn("Project planning notes")))[-1]
        message_id = run[1]["input_message_id"]
        path = CHATS + "/search"

        def hits(query: str, prefix: bool) -> list[dict]:
            return (
                self.client.get(path, headers=self.headers, params={"q": query, "prefix": prefix})
                .raise_for_status()
                .json()["items"]
            )

        results = hits("proj", True)
        self.assertEqual({hit["chat_id"] for hit in results}, {title_chat, message_chat})
        self.assertTrue(
            any(hit["message_id"] is None and hit["chat_id"] == title_chat for hit in results)
        )
        self.assertTrue(any(hit["message_id"] == message_id for hit in hits("proj | plann", True)))
        self.assertEqual(hits("proj", False), [])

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
