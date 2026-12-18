"""Regression checks for release ordering and version selection."""

import importlib.util
import os
import unittest
from unittest.mock import patch

os.environ.setdefault("GITHUB_REPOSITORY", "example/xenon")
os.environ.setdefault("GH_TOKEN", "unused")
spec = importlib.util.spec_from_file_location("release", ".github/scripts/release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)


class ReleaseTests(unittest.TestCase):
    def test_versions(self):
        self.assertEqual(release.next_version(None, []), "v0.1.0")
        self.assertEqual(
            release.next_version({"tag_name": "v0.2.3"}, ["fix: repair"]), "v0.2.4"
        )
        self.assertEqual(
            release.next_version({"tag_name": "v0.2.3"}, ["feat: add"]), "v0.3.0"
        )
        self.assertEqual(
            release.next_version({"tag_name": "v0.2.3"}, ["fix!: break"]), "v0.3.0"
        )
        self.assertEqual(
            release.next_version({"tag_name": "v1.2.3"}, ["BREAKING CHANGE: break"]),
            "v2.0.0",
        )

    def test_missing_counterpart_waits(self):
        with patch.object(
            release,
            "workflow_run",
            side_effect=[{"status": "completed", "conclusion": "success"}, None],
        ):
            with patch.object(release, "candidate") as candidate:
                self.assertFalse(release.publish("a" * 40, None, None, None))
                candidate.assert_not_called()

    def test_failed_commit_is_skipped(self):
        failed = {"status": "completed", "conclusion": "failure"}
        passed = {"status": "completed", "conclusion": "success"}
        with patch.object(release, "workflow_run", side_effect=[failed, passed]):
            with patch.object(release, "candidate") as candidate:
                self.assertTrue(release.publish("a" * 40, None, None, None))
                candidate.assert_not_called()

    def test_release_uses_recorded_digests(self):
        passed = {"status": "completed", "conclusion": "success"}
        backend = "ghcr.io/example/xenon-backend@sha256:" + "1" * 64
        web = "ghcr.io/example/xenon-web@sha256:" + "2" * 64
        body = f"Commit: {'a' * 40}\nBackend: {backend}\nWeb: {web}\n\nChanges:\n- first release"
        reservation = {"tag_name": "v0.1.0", "draft": True, "body": body, "id": 42}
        probe = unittest.mock.Mock(returncode=1, stdout="", stderr="manifest unknown")
        with (
            patch.object(release, "workflow_run", return_value=passed),
            patch.object(release, "candidate", side_effect=[backend, web]),
            patch.object(release.subprocess, "run", return_value=probe),
            patch.object(
                release,
                "command",
                side_effect=[
                    "- first release",
                    "",
                    "sha256:" + "1" * 64,
                    "",
                    "sha256:" + "2" * 64,
                    "",
                ],
            ),
            patch.object(release, "api") as api,
        ):
            self.assertTrue(release.publish("a" * 40, None, reservation, None))
            api.assert_called_once_with(
                "/releases/42", "PATCH", {"draft": False, "make_latest": "true"}
            )

    def test_backlog_waits_for_oldest_commit(self):
        first, second = "a" * 40, "b" * 40
        present = unittest.mock.Mock(returncode=0)
        with (
            patch.object(release, "command", side_effect=["", first + "\n" + second]),
            patch.object(release, "releases", return_value=[]),
            patch.object(release.subprocess, "run", return_value=present),
            patch.object(release, "publish", return_value=False) as publish,
        ):
            release.main()
            publish.assert_called_once_with(first, None, None, None)

    def test_backlog_advances_after_failed_commit(self):
        first, second = "a" * 40, "b" * 40
        present = unittest.mock.Mock(returncode=0)
        with (
            patch.object(release, "command", side_effect=["", first + "\n" + second]),
            patch.object(release, "releases", return_value=[]),
            patch.object(release.subprocess, "run", return_value=present),
            patch.object(release, "publish", side_effect=[True, False]) as publish,
        ):
            release.main()
            self.assertEqual(
                [call.args[0] for call in publish.call_args_list], [first, second]
            )

    def test_backlog_skips_blocked_release_and_still_checks_next_commit(self):
        blocked = "1f9003d5fa28683bbcdd610c29eeb8dfe40690ab"
        next_commit = "b" * 40
        present = unittest.mock.Mock(returncode=0)
        with (
            patch.object(release, "command", side_effect=["", blocked + "\n" + next_commit]),
            patch.object(release, "releases", return_value=[]),
            patch.object(release.subprocess, "run", return_value=present),
            patch.object(release, "publish", return_value=False) as publish,
        ):
            release.main()
            publish.assert_called_once_with(next_commit, None, None, None)


if __name__ == "__main__":
    unittest.main()
