import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import rip_bluray

sys.path.insert(0, str(rip_bluray.HELPER.parent))


class WorkflowTests(unittest.TestCase):
    def test_scan_does_not_create_output(self):
        with tempfile.TemporaryDirectory() as temp:
            output = Path(temp) / "unused"
            with patch.object(sys, "argv", ["rip_bluray", str(output), "--drive", "1", "--scan"]), \
                 patch("rip_bluray.subprocess.call", return_value=0) as call:
                with self.assertRaises(SystemExit) as result:
                    rip_bluray.main()
            self.assertEqual(result.exception.code, 0)
            self.assertIn("1", call.call_args.args[0])
            self.assertFalse(output.exists())

    def test_episode_scan_passes_explicit_title_selection(self):
        args = ["rip_bluray", "--drive", "1", "--episodes", "2,1", "--scan"]
        with patch.object(sys, "argv", args), patch("rip_bluray.subprocess.call", return_value=0) as call:
            with self.assertRaises(SystemExit) as result:
                rip_bluray.main()
        self.assertEqual(result.exception.code, 0)
        command = call.call_args.args[0]
        self.assertIn("bluray-episodes", command)
        self.assertIn("--scan", command)
        self.assertEqual(command[-2:], ["--titles", "2,1"])

    @patch("bluray_rip.makemkv", return_value="makemkvcon")
    @patch("bluray_rip.ffmpeg", return_value="ffmpeg")
    def test_rip_and_convert_preserve_source_and_use_unique_folders(self, *_):
        commands = []

        def fake_run(command, log):
            commands.append(command)
            if "rip" in command:
                (log.parent / "feature.mkv").write_bytes(b"original")

        with tempfile.TemporaryDirectory() as temp:
            with patch.object(sys, "argv", ["rip_bluray", temp, "--drive", "1", "--title", "3"]), \
                 patch("rip_bluray.run", side_effect=fake_run):
                rip_bluray.main()
                rip_bluray.main()
            folders = list(Path(temp).iterdir())
            self.assertEqual(len(folders), 2)
            self.assertTrue(all((p / "feature.mkv").read_bytes() == b"original" for p in folders))
            self.assertEqual(commands[0][-2:], ["--title", "3"])
            self.assertIn("convert", commands[1])


if __name__ == "__main__":
    unittest.main()
