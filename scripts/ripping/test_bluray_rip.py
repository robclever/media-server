import unittest
import io
import subprocess
import tempfile
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from bluray_rip import (
    build_parser,
    choose_title,
    conversion_command,
    detect_episodes,
    export_dvd,
    export_bluray_episodes,
    parse_titles,
    robot_fields,
    rip_title,
    report_resolution,
    scan_source,
    Title,
)


SAMPLE = '''TINFO:0,2,0,"Main Feature"
TINFO:0,9,0,"2:14:03"
TINFO:0,11,0,"73123456789"
TINFO:0,16,0,"00800.mpls"
TINFO:1,2,0,"Extras, Behind the Scenes"
TINFO:1,9,0,"0:12:10"
TINFO:1,11,0,"4123456789"
TINFO:1,16,0,"00801.mpls"'''


class ParsingTests(unittest.TestCase):
    @patch("bluray_rip.inspect_source")
    def test_failed_drive_scan_does_not_switch_discs(self, inspect):
        inspect.return_value = ([], subprocess.CompletedProcess([], 1, stdout="failed", stderr=""))
        with self.assertRaises(SystemExit):
            scan_source(2)
        inspect.assert_called_once_with("disc:2", 2)

    @patch("bluray_rip.inspect_source")
    def test_explicit_dvd_folder_is_used(self, inspect):
        inspect.return_value = ([Title(1)], subprocess.CompletedProcess([], 0, stdout="", stderr=""))
        _, source = scan_source(0, dvd_folder=Path("/Volumes/TURBO"))
        self.assertEqual(source, "file:/Volumes/TURBO")
        inspect.assert_called_once_with(source, 2)

    @patch("bluray_rip.shutil.which", return_value=None)
    def test_resolution_report_handles_missing_probe(self, _which):
        output = io.StringIO()
        with redirect_stdout(output):
            report_resolution(Path("movie.mkv"), "Source")
        self.assertIn("unavailable (ffprobe not found)", output.getvalue())

    @patch("bluray_rip.subprocess.run")
    @patch("bluray_rip.shutil.which", return_value="ffprobe")
    def test_resolution_report_reads_dimensions(self, _which, run):
        run.return_value.stdout = '{"streams":[{"width":720,"height":480}]}'
        output = io.StringIO()
        with redirect_stdout(output):
            report_resolution(Path("movie.mkv"), "Source")
        self.assertIn("720 x 480 pixels (encoded)", output.getvalue())

    def test_robot_fields_preserve_quoted_comma(self):
        self.assertEqual(robot_fields('1,2,0,"Extras, Behind the Scenes"')[3],
                         "Extras, Behind the Scenes")

    def test_parse_titles(self):
        titles = parse_titles(SAMPLE)
        self.assertEqual(len(titles), 2)
        self.assertEqual(titles[0].duration, "2:14:03")
        self.assertEqual(titles[0].playlist, "00800.mpls")
        self.assertEqual(titles[1].name, "Extras, Behind the Scenes")

    def test_largest_title_is_default(self):
        titles = parse_titles(SAMPLE)
        self.assertEqual(choose_title(titles, None).number, 0)
        self.assertEqual(choose_title(titles, 1).number, 1)

    @patch("bluray_rip.convert")
    @patch("bluray_rip.rip_title", return_value=[Path("original.mkv")])
    @patch("bluray_rip.scan_source")
    def test_dvd_exports_separate_episodes_and_reports_count(self, scan, rip_title, convert):
        scan.return_value = ([
            Title(0, duration="1:06:00", size_bytes=3000),
            Title(1, name="Pilot: Part / One", duration="0:22:00", size_bytes=1000),
            Title(2, duration="0:22:20", size_bytes=1010),
            Title(3, duration="0:21:40", size_bytes=980),
            Title(4, duration="0:03:10", size_bytes=100),
        ], "disc:0")
        args = build_parser().parse_args(
            ["dvd-export", "output", "movie", "--episode-folder", "Season 1 Disc 2",
             "--episode-name", "2=Confirmed Episode"]
        )
        log = io.StringIO()
        with redirect_stdout(log):
            export_dvd(args)
        self.assertIn("Found 3 likely episodes", log.getvalue())
        scan.assert_called_once()
        self.assertEqual([call.args[2].number for call in rip_title.call_args_list], [1, 2, 3])
        folder = Path("output") / "Season 1 Disc 2"
        self.assertEqual([call.args[1] for call in rip_title.call_args_list],
                         [folder / f"title-{number}" for number in (1, 2, 3)])
        self.assertTrue(all(call.args[1].parent == folder for call in convert.call_args_list))
        self.assertEqual([call.args[1].name for call in convert.call_args_list],
                         ["Episode 01 - Pilot Part One (title 1).mp4",
                          "Episode 02 - Confirmed Episode (title 2).mp4", "Episode 03 (title 3).mp4"])

    @patch("bluray_rip.convert")
    @patch("bluray_rip.rip_title", return_value=[Path("original.mkv")])
    @patch("bluray_rip.scan_source")
    def test_bluray_episode_range_and_mkv_only_mode(self, scan, rip_title, convert):
        scan.return_value = ([
            Title(0, duration="0:05:00"),
            Title(1, name="Pilot", duration="0:05:01"),
            Title(2, duration="2:59:59"),
            Title(3, duration="3:00:00"),
            Title(4, duration="unknown"),
        ], "disc:1")
        parser = build_parser()
        output = io.StringIO()
        with redirect_stdout(output):
            export_bluray_episodes(parser.parse_args(["bluray-episodes", "output", "--scan"]))
            rip_title.assert_not_called()
            self.assertEqual(
                [line.split() for line in output.getvalue().splitlines()[-3:]],
                [["Title", "Runtime", "Name"], ["1", "0:05:01", "Pilot"], ["2", "2:59:59", "-"]],
            )
            export_bluray_episodes(parser.parse_args(["bluray-episodes", "output", "--mkv-only"]))
        self.assertIn("Found 2 candidate episode titles (disc titles 1, 2).", output.getvalue())
        self.assertEqual([call.args[2].number for call in rip_title.call_args_list], [1, 2])
        convert.assert_not_called()

    def test_1923_disc_two_groups_extended_episode_with_other_episodes(self):
        titles = [
            Title(0, duration="0:55:06", size_bytes=1160),
            Title(1, duration="1:09:51", size_bytes=1560),
            Title(2, duration="0:54:30", size_bytes=1190),
            Title(3, duration="0:07:21", size_bytes=130),
            Title(4, duration="0:06:56", size_bytes=130),
            Title(5, duration="0:05:42", size_bytes=110),
        ]
        self.assertEqual([title.number for title in detect_episodes(titles)], [0, 1, 2])

    def test_1923_disc_three_groups_two_episodes_despite_cluster_of_extras(self):
        titles = [
            Title(0, duration="0:51:55", size_bytes=1050),
            Title(1, duration="1:07:31", size_bytes=1350),
            Title(2, duration="0:05:32", size_bytes=100),
            Title(3, duration="0:08:14", size_bytes=150),
            Title(4, duration="0:43:35", size_bytes=820),
            Title(5, duration="0:13:45", size_bytes=240),
            Title(6, duration="0:15:10", size_bytes=280),
            Title(7, duration="0:17:38", size_bytes=330),
        ]
        self.assertEqual([title.number for title in detect_episodes(titles)], [0, 1])

    def test_disc_with_five_feature_length_episodes(self):
        titles = [
            Title(0, duration="0:00:11", size_bytes=10),
            Title(1, duration="1:30:40", size_bytes=1530),
            Title(2, duration="1:32:31", size_bytes=1560),
            Title(3, duration="1:25:27", size_bytes=1450),
            Title(4, duration="1:31:36", size_bytes=1550),
            Title(5, duration="1:30:29", size_bytes=1500),
        ]
        self.assertEqual([title.number for title in detect_episodes(titles)], [1, 2, 3, 4, 5])
        self.assertEqual(detect_episodes(titles[:3]), [])

    def test_movie_with_similar_extras_stays_single_title(self):
        titles = parse_titles(SAMPLE) + [Title(2, duration="0:12:15", size_bytes=4096)]
        self.assertEqual(detect_episodes(titles), [])

    @patch("bluray_rip.makemkv", return_value="makemkvcon")
    @patch("bluray_rip.subprocess.run", return_value=subprocess.CompletedProcess([], 0))
    def test_rip_fails_if_makemkv_exits_successfully_without_an_mkv(self, *_):
        with tempfile.TemporaryDirectory() as folder, redirect_stdout(io.StringIO()) as log:
            with self.assertRaisesRegex(SystemExit, "MakeMKV did not create an MKV"):
                rip_title("disc:0", Path(folder), Title(1), 2)
            self.assertNotIn("Rip complete", log.getvalue())

    @patch("bluray_rip.ffmpeg", return_value="/usr/local/bin/ffmpeg")
    def test_conversion_is_apple_compatible(self, _mock_ffmpeg):
        command = conversion_command(Path("in.mkv"), Path("out.mp4"), 20, False)
        self.assertIn("libx264", command)
        self.assertIn("yuv420p", command)
        self.assertIn("aac", command)
        self.assertIn("+faststart", command)
        self.assertEqual(command[-1], "out.mp4")

    @patch("bluray_rip.ffmpeg", return_value="/usr/local/bin/ffmpeg")
    def test_1080p_conversion_preserves_aspect_ratio(self, _mock_ffmpeg):
        command = conversion_command(
            Path("in.mkv"), Path("out.mp4"), 20, False, "1080p"
        )
        filter_value = command[command.index("-vf") + 1]
        self.assertIn("force_original_aspect_ratio=decrease", filter_value)
        self.assertIn("pad=1920:1080", filter_value)
        self.assertIn("setsar=1", filter_value)

    def test_scan_and_rip_default_to_two_second_minimum(self):
        parser = build_parser()
        self.assertEqual(parser.parse_args(["scan"]).min_length, 2)
        self.assertEqual(parser.parse_args(["rip", "output"]).min_length, 2)


if __name__ == "__main__":
    unittest.main()
