"""Unit tests for portable, isolated installation configuration."""
import json
import os
from pathlib import Path, PurePosixPath
import tempfile
import unittest
from unittest.mock import patch

from install_family_cinema import clean_env, compose_config, install, password_valid, write_new


class InstallTests(unittest.TestCase):
    def test_no_personal_paths_or_credentials_and_secure_defaults(self):
        config = compose_config("family-cinema-example", "cinema:local", PurePosixPath("/new user/Movies"), "127.0.0.1", 8089)
        app = config["services"]["app"]
        self.assertEqual(app["ports"], [{"target": 8080, "published": "8089", "host_ip": "127.0.0.1"}])
        self.assertEqual(app["volumes"][0]["source"], "/new user/Movies")
        self.assertTrue(app["volumes"][0]["read_only"])
        self.assertTrue(app["read_only"])
        self.assertEqual(app["cap_drop"], ["ALL"])
        self.assertEqual(config["volumes"], {"data": {}, "photos": {}})
        self.assertEqual(app["environment"]["OMDB_API_KEY"], "${OMDB_API_KEY:-}")
        self.assertNotIn("robclever", json.dumps(config))
        self.assertNotIn("192.168.", json.dumps(config))

    def test_media_dollar_sign_escaped_for_compose(self):
        config = compose_config("family-cinema-example", "cinema:local", PurePosixPath("/media/$family"), "0.0.0.0", 8080)
        self.assertEqual(config["services"]["app"]["volumes"][0]["source"], "/media/$$family")

    def test_environment_isolation(self):
        with patch.dict(os.environ, {"COMPOSE_FILE": "/other/compose.yaml", "COMPOSE_PROJECT_NAME": "other",
                                    "OMDB_API_KEY": "private", "PORT": "8080"}):
            actual = clean_env()
            for name in ("COMPOSE_FILE", "COMPOSE_PROJECT_NAME", "OMDB_API_KEY", "PORT"):
                self.assertNotIn(name, actual)

    def test_password_validation(self):
        self.assertTrue(password_valid("new-password-123"))
        for bad in ("short", "a" * 1025, "long enough\nsecret", "long enough\x00secret"):
            self.assertFalse(password_valid(bad))

    def test_existing_install_not_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / "install"
            directory.mkdir()
            original = directory / ".env"
            original.write_text("existing")
            with patch("install_family_cinema.run") as run:
                with self.assertRaises(FileExistsError):
                    install(directory, None, 8080, "127.0.0.1", "new-password-123")
                run.assert_not_called()
            self.assertEqual(original.read_text(), "existing")

    def test_missing_external_media_rejected_before_creation(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp) / "install"
            with self.assertRaises(ValueError):
                install(directory, Path(tmp) / "missing", 8080, "127.0.0.1", "new-password-123")
            self.assertFalse(directory.exists())

    def test_secret_file_created_private_and_exclusive(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / ".env"
            write_new(file, "OMDB_API_KEY=example\n")
            if os.name != "nt":
                self.assertEqual(file.stat().st_mode & 0o777, 0o600)
            with self.assertRaises(FileExistsError):
                write_new(file, "changed")
            self.assertEqual(file.read_text(), "OMDB_API_KEY=example\n")


if __name__ == "__main__":
    unittest.main()
