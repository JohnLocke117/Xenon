"""Checks for paired, monotonic release promotion."""

import importlib.util
import unittest

spec = importlib.util.spec_from_file_location("promote", ".github/scripts/promote.py")
promote = importlib.util.module_from_spec(spec)
spec.loader.exec_module(promote)

BACKEND = "ghcr.io/example/xenon-backend@sha256:" + "1" * 64
WEB = "ghcr.io/example/xenon-web@sha256:" + "2" * 64
FIELDS = {"Commit": "a" * 40, "Backend": BACKEND, "Web": WEB}
VALUES = "# Xenon 0.1.0, linux/amd64 manifests.\nimages:\n  api: old-api\n  web: old-web\n"


class PromotionTests(unittest.TestCase):
    def test_parse_release_requires_matching_repository_and_complete_pair(self):
        release = {"tag_name": "v0.2.0", "body": f"Commit: {FIELDS['Commit']}\nBackend: {BACKEND}\nWeb: {WEB}\n\nChanges:\n- change"}
        self.assertEqual(promote.parse_release(release, "example/xenon"), ("v0.2.0", FIELDS))
        with self.assertRaises(ValueError):
            promote.parse_release(release, "other/xenon")
        with self.assertRaises(ValueError):
            promote.parse_release({**release, "body": release["body"] + f"\nWeb: {WEB}"}, "example/xenon")

    def test_promotes_both_images_and_is_idempotent(self):
        result = promote.render(VALUES, "v0.2.0", FIELDS)
        self.assertIn("# Xenon 0.2.0, linux/amd64 manifests.", result)
        self.assertIn(f"  api: {BACKEND}\n", result)
        self.assertIn(f"  web: {WEB}\n", result)
        self.assertEqual(promote.render(result, "v0.2.0", FIELDS), result)

    def test_rejects_downgrade_and_same_version_with_different_images(self):
        with self.assertRaises(ValueError):
            promote.render(VALUES, "v0.0.9", FIELDS)
        with self.assertRaises(ValueError):
            promote.render(VALUES, "v0.1.0", FIELDS)

    def test_rejects_duplicate_image_keys(self):
        with self.assertRaises(ValueError):
            promote.render(VALUES + "  api: duplicate\n", "v0.2.0", FIELDS)


if __name__ == "__main__":
    unittest.main()
