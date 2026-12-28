#!/usr/bin/env python3
"""Upscale a full movie or export short comparison clips for TV playback.

Setup on your Mac
  Install FFmpeg and make sure ffmpeg and ffprobe are on PATH.
  For conventional upscaling, FFmpeg is the only dependency. From the repo root:

    python3 scripts/ripping/upscale_movie.py "movie.mkv" "movie-1080p.mp4" --method conventional

  For AI upscaling, create a Python environment:

    python3 -m venv /tmp/custom-plex-upscale
    /tmp/custom-plex-upscale/bin/python -m pip install 'opencv-contrib-python-headless>=4.10,<5'

  Download FSRCNN_x2.pb using the download button on this model page:
    https://github.com/Saafke/FSRCNN_Tensorflow/blob/master/models/FSRCNN_x2.pb

Run a full AI export
  Use a new MP4 path for the output. Leave --seconds unset for the full movie:

    /tmp/custom-plex-upscale/bin/python scripts/ripping/upscale_movie.py "movie.mkv" "movie-ai.mp4" --method ai --model "/path/to/FSRCNN_x2.pb"

  AI processes every frame on the CPU and can take considerably longer.

Run a preview
  Replace the movie and model paths with your own. Choose a new output directory.
  This example makes an 8-second preview starting at 5 minutes and 30 seconds:

    /tmp/custom-plex-upscale/bin/python scripts/ripping/upscale_preview.py "/path/to/movie.mp4" scripts/ripping/output/upscale-preview --model "/path/to/FSRCNN_x2.pb" --start 00:05:30 --seconds 8

  The default target is 1080p. Add --target 4k for UHD output and choose
  a different output directory if you already ran the 1080p example.

  Compare 01-source.mp4, 02-lanczos.mp4, and 03-ai.mp4 in the output directory.
  The two upscales fit within the target dimensions and preserve aspect ratio.
  If an unmarked interlaced source shows combing, add --deinterlace.
"""
import argparse
from datetime import timedelta
from fractions import Fraction
import json
import math
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time


FFMPEG = ['ffmpeg', '-nostdin', '-hide_banner', '-loglevel', 'error']
ENCODE = ['-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart']
AUDIO = ['-c:a', 'aac', '-ac', '2']


def ffmpeg(*args):
    subprocess.run([*FFMPEG, *args], check=True)


def source_video(source):
    probe = subprocess.check_output([
        'ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
        'stream=avg_frame_rate,r_frame_rate,field_order,width,height,sample_aspect_ratio,duration:stream_side_data=rotation:format=duration', '-of', 'json', str(source),
    ])
    metadata = json.loads(probe)
    streams = metadata['streams']
    if not streams:
        raise ValueError('The source has no video stream.')
    return streams[0], metadata.get('format', {}).get('duration')


def frame_rate(video):
    rate = next((candidate for candidate in (video.get('r_frame_rate'), video.get('avg_frame_rate'))
                 if candidate and candidate != '0/0' and Fraction(candidate) > 0), None)
    if rate is None:
        raise ValueError('Could not determine the source frame rate.')

    return rate


def fit_filter(target):
    width, height = (3840, 2160) if target == '4k' else (1920, 1080)
    return (f'scale={width}:{height}:flags=lanczos:force_original_aspect_ratio=decrease:'
            'force_divisible_by=2:reset_sar=1')


def deinterlace_filters(args, video):
    if args.deinterlace or video.get('field_order') in {'tt', 'bb', 'tb', 'bt'}:
        return ['bwdif=mode=send_frame']
    return []


def export_previews(args, source, output, video, upscaler, cv2):
    rate = frame_rate(video)
    fit = fit_filter(args.target)
    filters = deinterlace_filters(args, video)
    filters.extend(['scale=trunc(ih*dar/2)*2:trunc(ih/2)*2:flags=lanczos', 'setsar=1', f'fps={rate}'])

    with tempfile.TemporaryDirectory(prefix='.upscale-', dir=output.parent) as temporary:
        work = Path(temporary)
        exports = work / 'previews'
        frames = work / 'frames'
        enhanced = work / 'enhanced'
        for directory in (exports, frames, enhanced):
            directory.mkdir()
        reference = exports / '01-source.mp4'
        print('Preparing the source and Lanczos previews...', flush=True)
        ffmpeg('-ss', str(args.start), '-i', str(source), '-t', str(args.seconds or 8),
               '-map', '0:v:0', '-map', '0:a:0?', '-vf', ','.join(filters),
               *ENCODE, *AUDIO, str(reference))
        ffmpeg('-i', str(reference), '-map', '0:v:0', '-map', '0:a:0?',
               '-vf', fit, *ENCODE, '-c:a', 'copy', str(exports / '02-lanczos.mp4'))
        ffmpeg('-i', str(reference), '-map', '0:v:0', '-fps_mode', 'passthrough', str(frames / '%08d.png'))

        print('Enhancing frames with FSRCNN on the CPU...', flush=True)
        frame_paths = sorted(frames.glob('*.png'))
        if not frame_paths:
            raise ValueError('The selected segment has no video frames.')
        for frame in frame_paths:
            pixels = cv2.imread(str(frame))
            if pixels is None or not cv2.imwrite(str(enhanced / frame.name), upscaler.upsample(pixels)):
                raise ValueError(f'Could not enhance frame {frame.name}.')
        ffmpeg('-framerate', rate, '-i', str(enhanced / '%08d.png'), '-i', str(reference),
               '-map', '0:v:0', '-map', '1:a:0?', '-vf', fit, *ENCODE,
               '-c:a', 'copy', str(exports / '03-ai.mp4'))
        # A completed export appears all at once. An existing export is kept.
        if output.exists():
            raise ValueError(f'Output directory already exists: {output}')
        exports.rename(output)
    print(f'Comparison clips: {output}')



def duration_seconds(value):
    if not value or value == 'N/A':
        return None
    match = re.fullmatch(r'([+-]?)(?:(\d+):)?(?:(\d+):)?(\d+(?:\.\d*)?|\.\d+)(ms|us|s)?', value)
    if not match:
        return None
    sign, first, second, seconds, unit = match.groups()
    if first and not second:
        first, second = second, first
    amount = int(first or 0) * 3600 + int(second or 0) * 60 + float(seconds)
    return (-1 if sign == '-' else 1) * amount / {'ms': 1000, 'us': 1_000_000}.get(unit, 1)


def export_duration(args, video, container_duration):
    start = duration_seconds(args.start)
    if start is None:
        return args.seconds
    total = duration_seconds(video.get('duration')) or duration_seconds(container_duration)
    available = total - start if total is not None else None
    if available is None or available <= 0:
        return args.seconds
    return min(available, args.seconds) if args.seconds else available


def report_progress(position, total, started):
    elapsed = time.monotonic() - started
    speed = position / elapsed
    video_time = timedelta(seconds=int(position))
    if total is None or not speed:
        print(f'Progress estimating, {video_time} of video, {speed:.2f}x speed', flush=True)
        return
    percent = min(99.9, position / total * 100)
    remaining = timedelta(seconds=math.ceil(max(0, total - position) / speed))
    print(f'{percent:5.1f}% complete, estimated {remaining} remaining, '
          f'{video_time} of video, {speed:.2f}x speed', flush=True)


def conventional_export(command, total):
    print('Upscaling with FFmpeg...', flush=True)
    started = time.monotonic()
    with subprocess.Popen([*FFMPEG, '-stats_period', '5', '-progress', 'pipe:1', *command],
                          stdout=subprocess.PIPE, text=True) as process:
        position = 0
        for line in process.stdout:
            key, _, value = line.strip().partition('=')
            if key == 'out_time_us' and value != 'N/A':
                position = max(0, int(value) / 1_000_000)
            elif key == 'progress':
                report_progress(position, total, started)
        if process.wait():
            raise subprocess.CalledProcessError(process.returncode, process.args)


def full_ai(args, source, destination, video, filters, upscaler, numpy, total):
    width, height = video['width'], video['height']
    sar = video.get('sample_aspect_ratio', '1:1')
    aspect = Fraction(sar.replace(':', '/')) if sar not in {'N/A', '0:1'} else Fraction(1)
    if any(round(side.get('rotation', 0)) % 180 == 90 for side in video.get('side_data_list', [])):
        width, height = height, width
        aspect = 1 / aspect
    width = max(2, round(width * aspect / 2) * 2)
    height = max(2, height // 2 * 2)
    rate = frame_rate(video)
    duration = ['-t', str(args.seconds)] if args.seconds else []
    decode = [*FFMPEG, '-ss', args.start, '-i', str(source), *duration,
              '-map', '0:v:0', '-vf', ','.join([
                  *filters, f'scale={width}:{height}:flags=lanczos', 'setsar=1', f'fps={rate}:start_time=0',
              ]), '-pix_fmt', 'bgr24', '-f', 'rawvideo', 'pipe:1']
    encode = [*FFMPEG, '-f', 'rawvideo', '-pixel_format', 'bgr24', '-video_size', f'{width * 2}x{height * 2}',
              '-framerate', rate, '-i', 'pipe:0', '-ss', args.start, '-i', str(source), *duration,
              '-map', '0:v:0', '-map', '1:a:0?', '-map_chapters', '-1', '-vf', fit_filter(args.target),
              *ENCODE, *AUDIO, str(destination)]
    frame_size = width * height * 3
    fps = float(Fraction(rate))
    print('Enhancing frames with FSRCNN on the CPU...', flush=True)
    with subprocess.Popen(decode, stdout=subprocess.PIPE) as reader:
        try:
            with subprocess.Popen(encode, stdin=subprocess.PIPE) as writer:
                try:
                    count = 0
                    started = last_report = time.monotonic()
                    while data := reader.stdout.read(frame_size):
                        if len(data) != frame_size:
                            raise ValueError('FFmpeg returned an incomplete frame.')
                        pixels = numpy.frombuffer(data, dtype=numpy.uint8).reshape(height, width, 3)
                        writer.stdin.write(upscaler.upsample(pixels).tobytes())
                        count += 1
                        now = time.monotonic()
                        if count == 1 or now - last_report >= 5:
                            report_progress(count / fps, total, started)
                            last_report = now
                    if reader.wait() or not count:
                        raise ValueError('FFmpeg could not decode the selected video.')
                    print(f'Enhanced {count:,} frames. Finalizing MP4...', flush=True)
                    writer.stdin.close()
                    if writer.wait():
                        raise ValueError('FFmpeg could not encode the AI export.')
                finally:
                    if writer.poll() is None:
                        writer.kill()
        finally:
            if reader.poll() is None:
                reader.kill()


def export_movie(args, source, output, video, upscaler, numpy, total):
    filters = deinterlace_filters(args, video)
    with tempfile.TemporaryDirectory(prefix='.upscale-', dir=output.parent) as temporary:
        destination = Path(temporary) / 'movie.mp4'
        if args.method == 'ai':
            full_ai(args, source, destination, video, filters, upscaler, numpy, total)
        else:
            duration = ['-t', str(args.seconds)] if args.seconds else []
            conventional_export([
                '-ss', args.start, '-i', str(source), *duration,
                '-map', '0:v:0', '-map', '0:a:0?', '-vf', ','.join([*filters, fit_filter(args.target)]),
                *ENCODE, *AUDIO, str(destination),
            ], total)
        os.link(destination, output)
    print(f'100% complete. Upscaled movie: {output}')

def main(*, full_movie=False):
    description, instructions = __doc__.split('\n\n', 1)
    if full_movie:
        description = 'Upscale an entire movie to a playback-ready MP4.'
        instructions = instructions.split('Run a preview', 1)[0].rstrip()
        instructions += '\n\nThe default target is 1080p. Add --target 4k for UHD output.'
    parser = argparse.ArgumentParser(
        description=description,
        epilog=instructions,
        formatter_class=argparse.RawDescriptionHelpFormatter,
    )
    parser.add_argument('source', type=Path)
    output_help = 'new MP4 path' if full_movie else 'new MP4 path for a movie, or a new directory for comparison clips'
    parser.add_argument('output', type=Path, help=output_help)
    parser.add_argument('--start', type=str, default='0', help='FFmpeg timestamp, such as 00:05:30')
    if full_movie:
        parser.add_argument('--method', choices=('conventional', 'ai'), default='conventional',
                            help='upscaling method (default: conventional)')
        parser.add_argument('--seconds', type=int, help='limit the export to this many seconds')
    else:
        parser.add_argument('--method', choices=('conventional', 'ai', 'compare'), default='compare',
                            help='choose a full export method or compare short clips (default)')
        parser.add_argument('--seconds', type=int, metavar='SECONDS',
                            help='limit output duration (comparison defaults to 8 seconds, max 30)')
    parser.add_argument('--target', choices=('1080p', '4k'), default='1080p',
                        help='maximum output dimensions (default: 1080p)')
    parser.add_argument('--model', type=Path, help='FSRCNN_x2.pb model file for AI upscaling')
    parser.add_argument('--deinterlace', action='store_true', help='deinterlace even if unmarked')
    args = parser.parse_args()
    if args.seconds is not None and (args.seconds < 1 or (args.method == 'compare' and args.seconds > 30)):
        parser.error('Use a positive duration, up to 30 seconds in comparison mode.')
    if args.method != 'compare' and args.output.suffix.lower() != '.mp4':
        parser.error('Choose an output filename ending in .mp4.')
    if args.method != 'conventional' and (args.model is None or not args.model.is_file()):
        parser.error('Provide a local FSRCNN_x2.pb model file.')

    source, output = args.source.resolve(), args.output.absolute()
    if output.exists() or output.is_symlink():
        parser.error(f'Choose a new output path: {output}')
    errors = (OSError, subprocess.CalledProcessError, ValueError)
    upscaler = numpy = cv2 = None
    try:
        if args.method != 'conventional':
            import cv2
            import numpy

            errors += (cv2.error,)
            upscaler = cv2.dnn_superres.DnnSuperResImpl_create()
            upscaler.readModel(str(args.model))
            upscaler.setModel('fsrcnn', 2)
        video, container_duration = source_video(source)
        output.parent.mkdir(parents=True, exist_ok=True)
        if args.method == 'compare':
            export_previews(args, source, output, video, upscaler, cv2)
        else:
            export_movie(args, source, output, video, upscaler, numpy,
                         export_duration(args, video, container_duration))
    except ImportError:
        parser.exit(1, 'Install opencv-contrib-python-headless for AI upscaling.\n')
    except errors as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
