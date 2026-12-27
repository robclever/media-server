#!/usr/bin/env bash

# /Applications/MakeMKV.app/Contents/MacOS/makemkvcon -r info disc:999

set -euo pipefail

export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PYTHONUNBUFFERED=1

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
# MakeMKV drive 0 is the MATSHITA DVD drive on this Mac; drive 1 is the BU40N Blu-ray drive.
DRIVE=1
RUN_NAME="movie_$(date '+%Y-%m-%d_%H-%M-%S')"

if [[ "${1:-}" == "--help" || "${1:-}" == "-h" ]]; then
    echo "Usage: $0 [output-directory] [title-number | --movie | --episodes 1,2,3] [--episode-folder NAME]"
    echo
    echo "With no title selection, detect and report likely DVD episodes, then export each separately."
    echo "If no clear episode group is found, export the largest title."
    echo "Use --episode-name TITLE=NAME to supply a confirmed episode name (repeatable)."
    echo "Default output: $SCRIPT_DIR/output"
    echo "DVD drive: $DRIVE (MATSHITA on this Mac)"
    exit 0
fi

OUTPUT_ROOT="$SCRIPT_DIR/output"
if [[ $# -gt 0 && "$1" != --* ]]; then
    OUTPUT_ROOT="$1"
    shift
fi
if [[ $# -gt 0 && "$1" != --* ]]; then
    set -- --title "$@"
fi

command -v python3 >/dev/null 2>&1 || {
    echo "Error: python3 is required." >&2
    exit 1
}

command -v ffmpeg >/dev/null 2>&1 || {
    echo "Error: FFmpeg is required. Install it with: brew install ffmpeg" >&2
    exit 1
}

mkdir -p "$OUTPUT_ROOT"
RUN_DIR="$(mktemp -d "$OUTPUT_ROOT/${RUN_NAME}_XXXXXX")"
LOG_FILE="$RUN_DIR/run.log"
run_logged() {
    "$@" 2>&1 | tee -a "$LOG_FILE"
}
trap 'status=$?; if (( status != 0 )); then echo "Run failed (exit $status). Diagnostics: $LOG_FILE" >&2; fi' EXIT
echo "Output folder: $RUN_DIR"
echo "Log: $LOG_FILE"
echo "Using MakeMKV drive $DRIVE (DVD drive)."

echo "The initial disc scan can take several minutes; progress will appear below."
run_logged python3 "$SCRIPT_DIR/bluray_rip.py" --drive "$DRIVE" \
    dvd-export "$RUN_DIR" "$RUN_NAME" "$@"

echo
echo "Finished. Original MKVs and native-resolution MP4s are in $RUN_DIR."
