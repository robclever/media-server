# DVD and Blu-ray ripping tools

A free-to-use macOS/Linux command-line tool for copying a DVD, Blu-ray, or UHD
Blu-ray that you own or are otherwise authorized to copy. It uses MakeMKV and keeps the
original video, HDR metadata, audio tracks, chapters, and subtitles without
quality loss or re-encoding.

The rip and conversion output reports the encoded video dimensions and whether
video is copied or lossily re-encoded. Dimensions require `ffprobe` (normally
installed with FFmpeg); if it is unavailable, ripping still works. Encoded
dimensions do not necessarily match the displayed shape of an anamorphic DVD.

Run the examples below from the Custom Plex repository root. The tools live in
`scripts/ripping/`, and their default working output is
`scripts/ripping/output/`. That output directory is excluded from Git because
disc images and converted movies are large.

## Cost and open-source status

The script is free. MakeMKV's current beta can also be used at no cost and its
official download page resets the trial when a new beta is installed. MakeMKV is
proprietary, however. It is used here because the fully open-source alternatives
(`libbluray`, `libaacs`, and FFmpeg) cannot reliably decrypt arbitrary commercial
4K UHD discs without separately supplied disc keys.

If your source is unencrypted or has already been decrypted, FFmpeg is a fully
open-source remuxing option, but that is a different workflow from reading a
typical retail UHD disc.

## Requirements

- An optical drive that can read the disc. UHD discs require a compatible UHD
  drive/firmware; ordinary DVD drives work for DVDs.
- The [no-cost MakeMKV beta](https://www.makemkv.com/download/). On macOS, install the app in
  `/Applications`; the script finds its bundled `makemkvcon` automatically.
- Enough free disk space. A UHD feature commonly requires tens of gigabytes.

This project does not include keys, firmware, or decryption code. Laws governing
copying and access-control circumvention vary by location; use it only where you
have authorization and doing so is legal.

## Usage

Insert a DVD or Blu-ray and list its titles:

```sh
python3 scripts/ripping/bluray_rip.py scan
```

Titles as short as two seconds are included by default. Change the threshold if
needed with `scan --min-length 1` or `rip ... --min-length 1`.

Rip the largest title (usually the main feature):

```sh
python3 scripts/ripping/bluray_rip.py rip "/path/to/output-folder"
```

Or select a title shown by `scan`:

```sh
python3 scripts/ripping/bluray_rip.py rip "/path/to/output-folder" --title 3
```

For a second optical drive, place the global option before the command:

```sh
python3 scripts/ripping/bluray_rip.py --drive 1 scan
```

### Rip and convert in one command

On macOS/Linux, the DVD script scans the disc for likely episode titles and
exports them as separate native-resolution H.264/AAC MP4s. If it finds no
clear episode group, it exports the largest title:

```sh
./scripts/ripping/rip_movie.sh
```

This script explicitly uses MakeMKV drive `0`, the MATSHITA DVD drive on this
Mac (verified with `TURBO` inserted). The BU40N Blu-ray drive is `1`; use
`rip_bluray.py --drive 1` for that drive. Recheck drive numbers if the connected
drives change.

If a DVD cannot be read in disc mode, select its mounted folder explicitly,
for example `python3 scripts/ripping/bluray_rip.py --dvd-folder /Volumes/TURBO scan`.
The tools do not automatically switch to another mounted disc when a scan fails.

The initial scan may take several minutes on DVDs with complex menus. The script
prints MakeMKV scan activity as it works; wait until it displays the title list
and begins ripping.

By default it creates a timestamped folder under `scripts/ripping/output`. You
can provide an output directory and a different title number:

```sh
./scripts/ripping/rip_movie.sh "/path/to/output" 3
```

Before ripping, the script reports the number of likely episodes and their
MakeMKV title numbers. It looks for similarly timed titles and can skip a
combined play-all title. Episode filenames follow disc title order and include
the title number. The script includes unique episode names reported by MakeMKV
when available. To supply a confirmed name, repeat `--episode-name` for each
MakeMKV title number you want to label:

```sh
./scripts/ripping/rip_movie.sh --episodes 0,1 \
  --episode-name "0=First Episode Name" --episode-name "1=Second Episode Name"
```

The original MKVs are retained in per-title subfolders.

If the disc layout is ambiguous, list its titles with
`python3 scripts/ripping/bluray_rip.py --drive 0 scan`. Then choose episode
titles in the order you want, or force largest-title mode for a movie:

```sh
./scripts/ripping/rip_movie.sh --episodes 2,4,5
./scripts/ripping/rip_movie.sh --movie
```

To group episodes from the disc in a named folder inside the timestamped run
directory, use:

```sh
./scripts/ripping/rip_movie.sh --episode-folder "1923 Season 1 Disc 3"
./scripts/ripping/rip_movie.sh --episodes 0,1 --episode-folder "1923 Season 1 Disc 3"
```

The named folder contains the episode MP4s and per-title MKV subfolders.

A disc that exposes episodes only as chapters within one title requires
chapter-based splitting.

### One-command Blu-ray rip

Run from the repository root:

```sh
python3 scripts/ripping/rip_bluray.py --drive 1 --scan
python3 scripts/ripping/rip_bluray.py --drive 1
```

The default drive is 0. On the current two-drive setup, the BU40N Blu-ray
drive is 1. Scan first to check title numbers; the largest title is selected
unless you pass `--title NUMBER`.

Each run creates a unique folder under `scripts/ripping/output/`, containing
the original MKV, a native-resolution H.264/AAC MP4, and `run.log`. An optional
positional path changes the output root. Existing runs are kept.

For an episodic Blu-ray, use `--episodes`. The script reports the candidate
count and accepts any title longer than 5 minutes and shorter than 3 hours.
The duration filter can include extras, so review the scan or pass an exact
list of MakeMKV title numbers in episode order.

```sh
python3 scripts/ripping/rip_bluray.py --drive 1 --scan --episodes
python3 scripts/ripping/rip_bluray.py --drive 1 --episodes
python3 scripts/ripping/rip_bluray.py --drive 1 --episodes 1,3,4
```

Each selected title gets its own original MKV subfolder and MP4.

Use `--mkv-only` to retain original video, audio, subtitles, and HDR without
conversion (recommended for UHD/HDR). MP4 conversion uses the first video and
audio tracks and does not include subtitles or preserve HDR. `--quality 18`
increases MP4 quality and file size; the default is 20.

Requires MakeMKV and, for MP4 conversion, FFmpeg. This script reuses
`bluray_rip.py`, which also supports DVDs. Interrupt with Ctrl+C;
partial output may remain. It does not publish or delete the source files.

## Convert for Apple devices

Install free FFmpeg once (`brew install ffmpeg` on macOS), then convert an MKV
to an MP4 that plays natively in QuickTime, Apple TV, iPhone, and iPad:

```sh
python3 scripts/ripping/bluray_rip.py convert "/path/to/movie.mkv"
```

The MP4 is written next to the MKV. The source is never deleted. The default
uses H.264 video, AAC audio, and broadly compatible 8-bit 4:2:0 pixels. Use
`--quality 18` for a larger/higher-quality file or `--quality 23` for a smaller
file. Existing output files are protected unless `--overwrite` is supplied.

To create a standard 1920x1080 file while preserving the source aspect ratio:

```sh
python3 scripts/ripping/bluray_rip.py convert movie.mkv movie_1080p.mp4 --resolution 1080p
```

Upscaling does not restore detail absent from a DVD; a 4:3 DVD is scaled to
1440x1080 and padded with black side bars instead of being stretched.

## Archive and publish to Custom Plex

The external drive named `My Passport` is mounted on the Pi at
`/mnt/dvd-library`. The publish script uploads directly into its
`Custom-Plex-Movies` folder through the Custom Plex server at `192.168.0.73`.
The server receives a hidden `.uploading` file first, so an interrupted transfer
cannot appear as a playable movie. The script refuses to upload if that folder
is not mounted from the expected Passport device.

Pass the movie as a path relative to `scripts/ripping`. This works even when the
command is launched from another directory:

```sh
python3 scripts/ripping/publish_movie.py \
  "output/movie_2026-09-16_15-01-44/The_Room.mp4" \
  --name "The Room (2003).mp4"
```

The default keeps the original rip output. To move it out of `output` after the
Passport copy passes size and SHA-256 verification, add `--move-source`:

```sh
python3 scripts/ripping/publish_movie.py "output/movie_folder/movie.mp4" \
  --name "Movie Title (2026).mp4" --move-source
```

Existing archive or server filenames are never overwritten. After publishing,
open Custom Plex, sign in as Parents, and click **Scan library**. The new movie
is parents-only until it is explicitly added to Baby.

## Test

```sh
python3 -m unittest discover -s scripts/ripping -p 'test_*.py' -v
```

### Upscale a full movie

Run `upscale_movie.py` for a full export. It defaults to conventional Lanczos
scaling with FFmpeg:

```sh
python3 scripts/ripping/upscale_movie.py "movie.mkv" "movie-1080p.mp4" --method conventional
```

Use `--method ai` with the Python environment and FSRCNN model described below:

```sh
/tmp/custom-plex-upscale/bin/python scripts/ripping/upscale_movie.py \
  "movie.mkv" "movie-ai-1080p.mp4" --method ai --model "/path/to/FSRCNN_x2.pb"
```

Both methods default to 1080p. Add `--target 4k` for UHD, or `--seconds 15`
to export just 15 seconds. The exports use H.264 video and the first audio
track as stereo AAC. Use a new output filename for each run. Both methods report
percent complete, estimated time remaining, video time, and processing speed
about every five seconds. If the source duration is unavailable, progress
reports video time and speed.

### Compare AI upscaling on a short clip

Run the preview on your Mac with FFmpeg and an isolated Python environment.
Download the [FSRCNN 2× model](https://github.com/Saafke/FSRCNN_Tensorflow/blob/master/models/FSRCNN_x2.pb)
to a local file named `FSRCNN_x2.pb`. The model runs on the CPU.

```sh
python3 -m venv /tmp/custom-plex-upscale
/tmp/custom-plex-upscale/bin/python -m pip install 'opencv-contrib-python-headless>=4.10,<5'
/tmp/custom-plex-upscale/bin/python scripts/ripping/upscale_preview.py \
  "/path/to/movie.mp4" scripts/ripping/output/upscale-preview \
  --start 00:05:30 --seconds 8 --model "/path/to/FSRCNN_x2.pb"
```

The new output directory contains three H.264 MP4 clips from the same segment.
The first keeps the source height and uses square pixels. The other two fit
within 1920 × 1080 while preserving the display aspect ratio. Use `--target 4k`
with a new output directory to fit within 3840 × 2160. The AI version
runs FSRCNN at 2×, then resizes to the same dimensions as the Lanczos clip.
All three use the first audio track if present. Compare the versions in motion
on the same screen. Sources marked interlaced are deinterlaced automatically.
Use `--deinterlace` if the source shows combing and its metadata does not mark
it as interlaced.
