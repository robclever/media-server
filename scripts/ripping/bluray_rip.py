#!/usr/bin/env python3
"""

Rip an authorized DVD, Blu-ray, or UHD Blu-ray title to MKV using MakeMKV.

python3 scripts/ripping/rip_bluray.py --drive 1

"""

from __future__ import annotations

import argparse
from collections import Counter
import csv
import json
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path


# DVD episode detection settings. Runtime thresholds are in seconds.
EPISODE_MIN_RUNTIME = 7 * 60
EPISODE_MAX_RUNTIME = 280 * 60
EPISODE_RUNTIME_TOLERANCE = 0.35  # Relative to the shortest episode.
EPISODE_RUNTIME_MIN_TOLERANCE = 60
EPISODE_LONG_RUNTIME = 70 * 60
EPISODE_LONG_GROUP_MIN_TITLES = 3
PLAY_ALL_RUNTIME_TOLERANCE = 0.10  # Relative to the combined episode runtime.


@dataclass(frozen=True)
class Title:
    number: int
    name: str = ""
    duration: str = ""
    size_bytes: int = 0
    playlist: str = ""

    @property
    def size_gib(self) -> float:
        return self.size_bytes / (1024**3)


def robot_fields(line: str) -> list[str]:
    """Parse MakeMKV's comma-separated robot output, including quoted commas."""
    return next(csv.reader([line], skipinitialspace=False, escapechar="\\"))


def parse_titles(output: str) -> list[Title]:
    fields: dict[int, dict[int, str]] = {}
    for line in output.splitlines():
        if not line.startswith("TINFO:"):
            continue
        try:
            title_no, info_code, _flags, value = robot_fields(line[6:])[:4]
            fields.setdefault(int(title_no), {})[int(info_code)] = value
        except (ValueError, IndexError):
            continue

    titles = []
    for number, info in fields.items():
        try:
            size = int(info.get(11, "0"))  # source file size in bytes
        except ValueError:
            size = 0
        titles.append(
            Title(
                number=number,
                name=info.get(2, ""),       # title name
                duration=info.get(9, ""),   # duration
                size_bytes=size,
                playlist=info.get(16, ""),  # playlist file name
            )
        )
    return sorted(titles, key=lambda title: title.number)


def makemkv() -> str:
    executable = shutil.which("makemkvcon")
    if executable:
        return executable
    candidates = [
        Path("/Applications/MakeMKV.app/Contents/MacOS/makemkvcon"),
        Path("/usr/bin/makemkvcon"),
        Path("/usr/local/bin/makemkvcon"),
        Path("/opt/homebrew/bin/makemkvcon"),
    ]
    for candidate in candidates:
        if candidate.is_file():
            return str(candidate)
    # Also support running directly from the official macOS installer image.
    for candidate in sorted(
        Path("/Volumes").glob("makemkv_v*/MakeMKV.app/Contents/MacOS/makemkvcon"),
        reverse=True,
    ):
        if candidate.is_file():
            return str(candidate)
    raise SystemExit(
        "MakeMKV was not found. Install the no-cost beta from "
        "https://www.makemkv.com/download/ and then run this command again."
    )


def ffmpeg() -> str:
    executable = shutil.which("ffmpeg")
    if executable:
        return executable
    raise SystemExit(
        "FFmpeg was not found. On macOS, install it with: brew install ffmpeg"
    )


def report_resolution(path: Path, label: str) -> None:
    """Report encoded dimensions when ffprobe is available, without blocking a rip."""
    probe = shutil.which("ffprobe")
    if not probe:
        print(f"{label} resolution: unavailable (ffprobe not found)", flush=True)
        return
    try:
        result = subprocess.run(
            [probe, "-v", "error", "-select_streams", "v:0", "-show_entries",
             "stream=width,height", "-of", "json", str(path)],
            capture_output=True, text=True, check=True,
        )
        stream = json.loads(result.stdout)["streams"][0]
        resolution = f"{stream['width']} x {stream['height']} pixels (encoded)"
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, IndexError, TypeError):
        resolution = "unavailable (could not read video dimensions)"
    print(f"{label} resolution: {resolution}", flush=True)


def conversion_command(
    source: Path,
    destination: Path,
    quality: int,
    overwrite: bool,
    resolution: str = "source",
) -> list[str]:
    command = [
        ffmpeg(),
        "-hide_banner",
        "-y" if overwrite else "-n",
        "-i",
        str(source),
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-map_metadata",
        "0",
    ]
    if resolution == "1080p":
        command.extend(
            [
                "-vf",
                "scale=1920:1080:force_original_aspect_ratio=decrease:flags=lanczos,"
                "pad=1920:1080:(ow-iw)/2:(oh-ih)/2,setsar=1",
            ]
        )
    command.extend([
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        str(quality),
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(destination),
    ])
    return command


def convert(
    source: Path,
    output: Path | None,
    quality: int,
    overwrite: bool,
    resolution: str,
) -> None:
    source = source.expanduser().resolve()
    if not source.is_file():
        raise SystemExit(f"Input file does not exist: {source}")
    if source.suffix.lower() != ".mkv":
        raise SystemExit("The convert command expects an .mkv input file.")
    destination = (output or source.with_suffix(".mp4")).expanduser().resolve()
    if destination == source:
        raise SystemExit("Input and output paths must be different.")
    if destination.exists() and not overwrite:
        raise SystemExit(
            f"Output already exists: {destination}\nUse --overwrite to replace it."
        )
    destination.parent.mkdir(parents=True, exist_ok=True)
    print(f"Converting {source.name} to Apple-compatible MP4...")
    report_resolution(source, "Source")
    print(f"Video compression: lossy H.264 re-encode (CRF {quality}); "
          "audio is re-encoded as AAC at 192 kbps.", flush=True)
    try:
        completed = subprocess.run(
            conversion_command(source, destination, quality, overwrite, resolution)
        )
    except KeyboardInterrupt:
        raise SystemExit("\nConversion cancelled; a partial output may remain.") from None
    if completed.returncode != 0:
        raise SystemExit(f"FFmpeg failed with exit code {completed.returncode}.")
    report_resolution(destination, "MP4")
    print(f"Conversion complete: {destination}")


def inspect_source(
    source: str, min_length: int
) -> tuple[list[Title], subprocess.CompletedProcess[str]]:
    command = [
        makemkv(),
        "-r",
        "--cache=1",
        "--progress=-same",
        f"--minlength={min_length}",
        "info",
        source,
    ]
    process = subprocess.Popen(
        command,
        stdin=subprocess.DEVNULL,
        text=True,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        bufsize=1,
    )
    output_lines: list[str] = []
    assert process.stdout is not None
    # Display errors as well as status; only omit repetitive short-title notices.
    last_percent = -1
    for line in scan_lines(process):
        output_lines.append(line)
        if line.startswith(("PRGT:", "PRGC:")):
            print(f"  {robot_fields(line[5:])[-1]}", file=sys.stderr, flush=True)
        elif line.startswith("PRGV:"):
            try:
                current, total, maximum = map(int, robot_fields(line[5:]))
                percent = total * 100 // maximum if maximum else 0
                if percent != last_percent:
                    print(f"  Scan progress: {percent}%", file=sys.stderr, flush=True)
                    last_percent = percent
            except ValueError:
                pass
        if line.startswith("MSG:"):
            try:
                message = robot_fields(line[4:])
                if int(message[0]) != 3025:
                    print(f"  {message[3]}", file=sys.stderr, flush=True)
            except (ValueError, IndexError):
                pass
    return_code = process.wait()
    result = subprocess.CompletedProcess(
        command,
        return_code,
        stdout="".join(output_lines),
        stderr="",
    )
    return parse_titles(result.stdout), result


def scan_lines(process):
    """Stop the scanner when the user interrupts the wrapper."""
    try:
        yield from process.stdout
    except KeyboardInterrupt:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        raise SystemExit("\nScan cancelled; MakeMKV stopped.") from None
    finally:
        process.stdout.close()


def scan_source(drive: int, min_length: int = 2, dvd_folder: Path | None = None) -> tuple[list[Title], str]:
    disc_source = f"file:{dvd_folder.expanduser().resolve()}" if dvd_folder else f"disc:{drive}"
    titles, result = inspect_source(disc_source, min_length)
    if titles:
        return titles, disc_source

    raise SystemExit(
        f"No titles were found on {disc_source}. See the MakeMKV messages above "
        "for the cause. Check the drive number or select a DVD folder explicitly "
        "with --dvd-folder."
    )


def print_titles(titles: list[Title]) -> None:
    print(f"{'Title':>5}  {'Size':>9}  {'Duration':>10}  {'Playlist':>12}  Name")
    for title in titles:
        print(
            f"{title.number:>5}  {title.size_gib:>7.2f} GB  "
            f"{title.duration or '-':>10}  {title.playlist or '-':>12}  {title.name or '-'}"
        )


def print_scan_summary(titles: list[Title]) -> None:
    print(f"\n{'Title':>5}  {'Runtime':>10}  Name")
    for title in titles:
        print(f"{title.number:>5}  {title.duration or '-':>10}  {title.name or '-'}")


def choose_title(titles: list[Title], requested: int | None) -> Title:
    if requested is None:
        return max(titles, key=lambda title: title.size_bytes)
    for title in titles:
        if title.number == requested:
            return title
    available = ", ".join(str(title.number) for title in titles)
    raise SystemExit(f"Title {requested} was not found. Available titles: {available}")


def rip_title(source: str, output: Path, title: Title, min_length: int) -> list[Path]:
    output = output.expanduser().resolve()
    output.mkdir(parents=True, exist_ok=True)
    existing = set(output.glob("*.mkv"))
    print(
        f"\nRipping title {title.number} ({title.size_gib:.2f} GB, "
        f"{title.duration or 'unknown duration'}) to {output}"
    )
    command = [
        makemkv(),
        "--progress=-same",
        f"--minlength={min_length}",
        "mkv",
        source,
        str(title.number),
        str(output),
    ]
    try:
        completed = subprocess.run(command, stdin=subprocess.DEVNULL)
    except KeyboardInterrupt:
        raise SystemExit("\nRip cancelled.") from None
    if completed.returncode != 0:
        raise SystemExit(f"MakeMKV failed with exit code {completed.returncode}.")
    new_files = {path for path in output.glob("*.mkv") if path.is_file()} - existing
    if not new_files:
        if not output.is_dir():
            raise SystemExit(f"Rip failed: the output folder disappeared during the rip: {output}")
        raise SystemExit(f"Rip failed: MakeMKV did not create an MKV for title {title.number} in {output}.")
    print("MKV video: copied from disc without re-encoding (source compression retained).")
    for path in sorted(new_files):
        report_resolution(path, f"MKV {path.name}")
    print(f"\nRip complete. Output directory: {output}")
    return sorted(new_files)


def rip(drive: int, output: Path, title_no: int | None, min_length: int, dvd_folder: Path | None = None) -> None:
    titles, source = scan_source(drive, min_length, dvd_folder)
    print_titles(titles)
    rip_title(source, output, choose_title(titles, title_no), min_length)


def duration_seconds(title: Title) -> int:
    try:
        hours, minutes, seconds = map(int, title.duration.split(":"))
    except ValueError:
        return 0
    return hours * 3600 + minutes * 60 + seconds


def detect_episodes(titles: list[Title]) -> list[Title]:
    """Find a single group of similar-length titles on an episodic disc."""
    candidates = sorted((duration_seconds(title), title.number, title) for title in titles
                        if EPISODE_MIN_RUNTIME <= duration_seconds(title) <= EPISODE_MAX_RUNTIME)
    if not candidates:
        return []
    largest = choose_title(titles, None)
    largest_duration = duration_seconds(largest)
    groups = []
    # Allow extended episodes, such as a 70-minute episode alongside 55-minute episodes.
    for index, (shortest, _, _) in enumerate(candidates):
        tolerance = max(EPISODE_RUNTIME_MIN_TOLERANCE, shortest * EPISODE_RUNTIME_TOLERANCE)
        group = [title for length, _, title in candidates[index:]
                 if length <= shortest + tolerance]
        if len(group) < 2:
            continue
        combined = sum(map(duration_seconds, group))
        # Discard clusters of extras before comparing the remaining groups.
        if largest in group:
            # Require a stronger signal for feature-length titles on a multi-movie disc.
            if largest_duration > EPISODE_LONG_RUNTIME and len(group) < EPISODE_LONG_GROUP_MIN_TITLES:
                continue
        elif abs(largest_duration - combined) > combined * PLAY_ALL_RUNTIME_TOLERANCE:
            continue
        groups.append(group)
    groups.sort(key=len, reverse=True)
    if not groups or (len(groups) > 1 and len(groups[0]) == len(groups[1])):
        return []
    return sorted(groups[0], key=lambda title: title.number)


def filename_episode_name(name: str) -> str:
    """Turn a disc label into a portable filename component."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', " ", name)
    name = " ".join(name.split()).strip(" .")
    return name.encode("utf-8")[:180].decode("utf-8", errors="ignore").rstrip(" .")


def export_dvd(args: argparse.Namespace) -> None:
    titles, source = scan_source(args.drive, dvd_folder=args.dvd_folder)
    print_titles(titles)
    episodes = []
    if args.episodes:
        episodes = [choose_title(titles, number) for number in args.episodes]
    elif args.title is None and not args.movie:
        episodes = detect_episodes(titles)
    if episodes:
        label = "Selected" if args.episodes else "Found"
        print(f"{label} {len(episodes)} likely episodes on this DVD "
              f"(disc titles {', '.join(str(title.number) for title in episodes)}).", flush=True)
    else:
        if args.title is None and not args.movie:
            print("No clear group of episode titles found. Ripping the largest title.", flush=True)

    if episodes:
        output = args.output
        if args.episode_folder:
            output /= args.episode_folder
            print(f"Episode output folder: {output}", flush=True)
        export_episodes(source, output, episodes, overrides=args.episode_name)
        return
    if args.episode_name:
        raise SystemExit("Episode names require an episode selection.")
    title = choose_title(titles, args.title)
    files = rip_title(source, args.output, title, 2)
    if len(files) != 1:
        raise SystemExit(f"Expected one new MKV for title {title.number}, found {len(files)}.")
    convert(files[0], args.output / f"{args.name}.mp4", 20, False, "source")


def export_episodes(source, output, episodes, *, overrides=(), min_length=2, quality=20, mkv_only=False):
    names = dict(overrides)
    if len(names) != len(overrides):
        raise SystemExit("Provide at most one episode name per disc title.")
    unused = names.keys() - {title.number for title in episodes}
    if unused:
        raise SystemExit(f"Episode names supplied for unselected titles: {', '.join(map(str, sorted(unused)))}.")
    embedded_counts = Counter(title.name.strip().casefold() for title in episodes)
    for index, title in enumerate(episodes, 1):
        embedded = title.name.strip()
        if embedded_counts[embedded.casefold()] != 1 or re.fullmatch(r"(?:title|episode)\s*#?\d+", embedded, re.I):
            embedded = ""
        name = filename_episode_name(names.get(title.number, embedded))
        stem = f"Episode {index:02d}"
        if name:
            stem += f" - {name}"
        stem += f" (title {title.number})"
        print(f"Ripping episode {index} of {len(episodes)} (disc title {title.number})...", flush=True)
        files = rip_title(source, output / f"title-{title.number}", title, min_length)
        if len(files) != 1:
            raise SystemExit(f"Expected one new MKV for title {title.number}, found {len(files)}.")
        if mkv_only:
            print(f"Original MKV: {files[0]}", flush=True)
        else:
            convert(files[0], output / f"{stem}.mp4", quality, False, "source")


def export_bluray_episodes(args: argparse.Namespace) -> None:
    titles, source = scan_source(args.drive, args.min_length, args.dvd_folder)
    if not args.scan:
        print_titles(titles)
    if args.titles:
        episodes = [choose_title(titles, number) for number in args.titles]
    else:
        episodes = [title for title in titles if 5 * 60 < duration_seconds(title) < 3 * 3600]
    numbers = ", ".join(str(title.number) for title in episodes)
    kind = "selected" if args.titles else "candidate"
    print(f"Found {len(episodes)} {kind} episode titles" + (f" (disc titles {numbers})." if numbers else "."),
          flush=True)
    if args.scan:
        print_scan_summary(episodes)
        return
    if not episodes:
        raise SystemExit("No candidate episodes. Use --scan to inspect disc titles.")
    export_episodes(source, args.output, episodes, min_length=args.min_length,
                    quality=args.quality, mkv_only=args.mkv_only)


def episode_numbers(value: str) -> list[int]:
    try:
        numbers = [int(part) for part in value.split(",")]
    except ValueError:
        raise argparse.ArgumentTypeError("Use comma-separated MakeMKV title numbers.") from None
    if any(number < 0 for number in numbers) or len(numbers) != len(set(numbers)):
        raise argparse.ArgumentTypeError("Use distinct, nonnegative MakeMKV title numbers.")
    return numbers


def episode_name_override(value: str) -> tuple[int, str]:
    number, _, name = value.partition("=")
    if not number.isascii() or not number.isdecimal() or not filename_episode_name(name):
        raise argparse.ArgumentTypeError("Use TITLE=NAME, for example '0=Episode Name'.")
    return int(number), name


def episode_folder_name(value: str) -> str:
    if not value.strip() or value in {".", ".."} or Path(value).name != value:
        raise argparse.ArgumentTypeError("Use a single folder name.")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Rip a DVD, Blu-ray, or UHD Blu-ray you are authorized to copy to MKV."
    )
    parser.add_argument("--drive", type=int, default=0, help="MakeMKV drive number (default: 0)")
    parser.add_argument("--dvd-folder", type=Path, help="explicit mounted DVD root for folder-mode recovery")
    subparsers = parser.add_subparsers(dest="command", required=True)
    scan_parser = subparsers.add_parser("scan", help="list the titles found on the disc")
    scan_parser.add_argument(
        "--min-length",
        type=int,
        default=2,
        help="ignore shorter titles, in seconds (default: 2)",
    )
    rip_parser = subparsers.add_parser("rip", help="rip one title without re-encoding")
    rip_parser.add_argument("output", type=Path, help="output directory")
    rip_parser.add_argument(
        "--title", type=int, help="title number; defaults to the largest title"
    )
    rip_parser.add_argument(
        "--min-length",
        type=int,
        default=2,
        help="ignore shorter titles, in seconds (default: 2)",
    )
    dvd_parser = subparsers.add_parser("dvd-export", help="rip a movie or separate DVD episodes to MP4")
    dvd_parser.add_argument("output", type=Path, help="output directory")
    dvd_parser.add_argument("name", help="base filename for a single movie")
    dvd_parser.add_argument("--episode-folder", type=episode_folder_name,
                            help="group episode MP4s and original MKVs in a named folder")
    dvd_parser.add_argument("--episode-name", action="append", type=episode_name_override, default=[],
                            metavar="TITLE=NAME", help="use a confirmed episode name (repeatable)")
    selection = dvd_parser.add_mutually_exclusive_group()
    selection.add_argument("--title", type=int, help="rip a specific title")
    selection.add_argument("--episodes", type=episode_numbers, help="rip these comma-separated titles in order")
    selection.add_argument("--movie", action="store_true", help="always rip the largest title")
    bluray_parser = subparsers.add_parser("bluray-episodes", help="scan or rip multiple Blu-ray titles")
    bluray_parser.add_argument("output", type=Path)
    bluray_parser.add_argument("--titles", type=episode_numbers)
    bluray_parser.add_argument("--scan", action="store_true")
    bluray_parser.add_argument("--mkv-only", action="store_true")
    bluray_parser.add_argument("--min-length", type=int, default=2)
    bluray_parser.add_argument("--quality", type=int, choices=range(16, 29), default=20)
    convert_parser = subparsers.add_parser(
        "convert", help="convert an MKV to an Apple-compatible H.264/AAC MP4"
    )
    convert_parser.add_argument("input", type=Path, help="source .mkv file")
    convert_parser.add_argument(
        "output", type=Path, nargs="?", help="output .mp4; defaults beside the input"
    )
    convert_parser.add_argument(
        "--quality",
        type=int,
        choices=range(16, 29),
        default=20,
        metavar="16-28",
        help="H.264 CRF quality; lower is better/larger (default: 20)",
    )
    convert_parser.add_argument(
        "--overwrite", action="store_true", help="replace an existing output file"
    )
    convert_parser.add_argument(
        "--resolution",
        choices=("source", "1080p"),
        default="source",
        help="keep source dimensions or upscale/pad to 1920x1080 (default: source)",
    )
    return parser


def main() -> None:
    args = build_parser().parse_args()
    if args.command == "scan":
        titles, _source = scan_source(args.drive, args.min_length, args.dvd_folder)
        print_scan_summary(titles)
    elif args.command == "rip":
        rip(args.drive, args.output, args.title, args.min_length, args.dvd_folder)
    elif args.command == "bluray-episodes":
        export_bluray_episodes(args)
    elif args.command == "dvd-export":
        export_dvd(args)
    else:
        convert(args.input, args.output, args.quality, args.overwrite, args.resolution)


if __name__ == "__main__":
    main()
