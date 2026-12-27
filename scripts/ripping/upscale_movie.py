#!/usr/bin/env python3
"""Upscale a full movie. Run with --help for setup and usage examples."""
from upscale_preview import main

"""
python3 scripts/ripping/upscale_movie.py "scripts/ripping/output/movie_2026-12-17_09-11-09_AZmppJ/movie_2026-12-17_09-11-09.mp4" \
    "scripts/ripping/output/movie_2026-12-17_09-11-09_AZmppJ/Epoch_Evolution.mp4"
"""

if __name__ == '__main__':
    main(full_movie=True)
