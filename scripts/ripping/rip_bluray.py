#!/usr/bin/env python3
"""Rip a Blu-ray title and optionally convert it to MP4 using the shared tools.

From the repository root, with the disc inserted and MakeMKV and FFmpeg installed:

    python3 scripts/ripping/rip_bluray.py --drive 1 --scan
    python3 scripts/ripping/rip_bluray.py --drive 1

The first command lists titles; the second rips the largest title and creates a
native-resolution MP4. Drive 1 is the BU40N on the current two-drive setup;
drive numbers can change. The default output is scripts/ripping/output, where
each run gets its own folder containing the original MKV, MP4, and run.log.
Use --episodes to export all titles longer than 5 minutes and shorter than
3 hours, or --episodes 1,3,4 to select exact MakeMKV titles. Add --scan to
preview the selection. Use --title NUMBER to select one title, --quality 18
for a larger MP4, or
--mkv-only to skip conversion. Run with --help for all options.
"""

from __future__ import annotations

import argparse
from datetime import datetime
from pathlib import Path
import subprocess
import sys
import tempfile

HELPER = Path(__file__).resolve().with_name("bluray_rip.py")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("output", nargs="?", type=Path,
                        default=Path(__file__).resolve().parent / "output")
    parser.add_argument("--drive", type=int, default=0, help="MakeMKV drive number")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--title", type=int, help="title number; default: largest title")
    selection.add_argument("--episodes", nargs="?", const="", metavar="TITLES",
                           help="export candidates over 5 minutes and under 3 hours, or a comma-separated title list")
    parser.add_argument("--scan", action="store_true", help="list titles without ripping")
    parser.add_argument("--mkv-only", action="store_true",
                        help="skip MP4 conversion; retain original video/audio (use for UHD/HDR)")
    parser.add_argument("--quality", type=int, choices=range(16, 29), default=20,
                        metavar="16-28", help="MP4 quality; lower is better/larger")
    parser.add_argument("--min-length", type=int, default=2, help="minimum title seconds")
    return parser


def run(command: list[str], log: Path) -> None:
    """Stream subprocess diagnostics to the terminal and the run log."""
    with log.open("a", encoding="utf-8") as output:
        with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              stdin=subprocess.DEVNULL, text=True) as process:
            try:
                assert process.stdout is not None
                for line in process.stdout:
                    print(line, end="", flush=True)
                    output.write(line)
                    output.flush()
                status = process.wait()
            except KeyboardInterrupt:
                process.terminate()
                try:
                    process.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
                raise
    if status:
        raise SystemExit(f"Command failed (exit {status}). Diagnostics: {log}")


def main() -> None:
    parser = build_parser()
    args = parser.parse_args()
    if args.drive < 0 or args.min_length < 0 or (args.title is not None and args.title < 0):
        parser.error("drive, title, and minimum length must be nonnegative")
    base = [sys.executable, "-u", str(HELPER)]
    disc = [*base, "--drive", str(args.drive)]
    if args.episodes is not None:
        batch = ["--min-length", str(args.min_length), "--quality", str(args.quality)]
        if args.episodes:
            batch.extend(["--titles", args.episodes])
        if args.mkv_only:
            batch.append("--mkv-only")
    if args.scan:
        command = [*disc, "scan", "--min-length", str(args.min_length)]
        if args.episodes is not None:
            command = [*disc, "bluray-episodes", str(args.output), "--scan", *batch]
        raise SystemExit(subprocess.call(command))

    # Check dependencies before spending time reading a disc.
    sys.path.insert(0, str(HELPER.parent))
    from bluray_rip import ffmpeg, makemkv
    makemkv()
    if not args.mkv_only:
        ffmpeg()

    root = args.output.expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    name = "bluray_" + datetime.now().strftime("%Y-%m-%d_%H-%M-%S")
    folder = Path(tempfile.mkdtemp(prefix=name + "_", dir=root))
    log = folder / "run.log"
    print(f"Output folder: {folder}", flush=True)
    if args.episodes is not None:
        run([*disc, "bluray-episodes", str(folder), *batch], log)
        return
    command = [*disc, "rip", str(folder), "--min-length", str(args.min_length)]
    if args.title is not None:
        command.extend(["--title", str(args.title)])
    run(command, log)
    try:
        sources = [path for path in folder.iterdir() if path.suffix.lower() == ".mkv" and path.is_file()]
    except FileNotFoundError:
        raise SystemExit(f"Rip output folder disappeared before conversion: {folder}") from None
    if len(sources) != 1:
        raise SystemExit(f"Expected one MKV, found {len(sources)}. Inspect {folder}")
    print(f"Original MKV: {sources[0]}", flush=True)
    if not args.mkv_only:
        destination = folder / (name + ".mp4")
        run([*base, "convert", str(sources[0]), str(destination),
             "--quality", str(args.quality)], log)
        print(f"Native-resolution MP4: {destination}")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        raise SystemExit("\nCancelled; partial files may remain in the output folder.") from None
