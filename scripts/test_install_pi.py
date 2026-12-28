"""Cross-platform tests for the workstation's SSH deployment orchestration."""
import io
from pathlib import Path
import subprocess
import unittest
from unittest.mock import MagicMock, patch

from install_pi import ARCHITECTURES, remote, ssh_command, transfer_image
from install_family_cinema import configure_docker, docker


class RemoteInstallTests(unittest.TestCase):
    def test_explicit_host_and_optional_key(self):
        self.assertEqual(ssh_command("pi@server")[-1], "pi@server")
        key = Path("my key")
        self.assertEqual(ssh_command("pi@server", key)[-3:], ["-i", str(key), "pi@server"])
        for invalid in ("", "-x", "pi@server other"):
            with self.assertRaises(ValueError):
                ssh_command(invalid)

    def test_remote_shell_quotes_paths_and_arguments(self):
        with patch("install_pi.subprocess.run") as run:
            remote(["ssh", "pi@server"], ["mkdir", "-p", "/media/My Movies;literal"])
            run.assert_called_once_with(
                ["ssh", "pi@server", "mkdir -p '/media/My Movies;literal'"], check=True
            )

    def test_target_platform_mapping(self):
        self.assertEqual(ARCHITECTURES["aarch64"], "linux/arm64")
        self.assertEqual(ARCHITECTURES["x86_64"], "linux/amd64")
        self.assertNotIn("armv7l", ARCHITECTURES)

    def test_image_is_streamed_not_passed_as_a_shell_command(self):
        source = MagicMock()
        source.stdout = io.BytesIO()
        source.wait.return_value = 0
        with patch("install_pi.subprocess.Popen") as popen, patch("install_pi.remote") as ssh:
            popen.return_value.__enter__.return_value = source
            transfer_image(["ssh", "pi@host"], ["sudo", "-n", "docker"], "cinema:test")
            popen.assert_called_once_with(["docker", "save", "cinema:test"], stdout=subprocess.PIPE)
            ssh.assert_called_once_with(["ssh", "pi@host"], ["sudo", "-n", "docker", "load"], stdin=source.stdout)

    def test_failed_image_save_is_detected(self):
        source = MagicMock()
        source.stdout = io.BytesIO()
        source.wait.return_value = 1
        source.returncode = 1
        with patch("install_pi.subprocess.Popen") as popen, patch("install_pi.remote"):
            popen.return_value.__enter__.return_value = source
            with self.assertRaises(subprocess.CalledProcessError):
                transfer_image(["ssh", "pi@host"], ["docker"], "cinema:test")

    def test_remote_docker_sudo_is_explicit_and_resettable(self):
        try:
            with patch("install_family_cinema.run") as run:
                configure_docker(True)
                docker("info")
                run.assert_called_once_with("sudo", "-n", "docker", "info")
                run.reset_mock()
                configure_docker(False)
                docker("info")
                run.assert_called_once_with("docker", "info")
        finally:
            configure_docker(False)


if __name__ == "__main__":
    unittest.main()
