#!/usr/bin/env python3
"""Set up a new, independent Family Cinema Docker Compose installation."""

import argparse
import getpass
import ipaddress
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import sys
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
DOCKER = ("docker",)


def run(*args, **kwargs):
    """Run a command without a shell; never print a password."""
    return subprocess.run(args, check=True, **kwargs)


def configure_docker(sudo=False):
    """Support Raspberry Pi hosts whose Docker access requires passwordless sudo."""
    global DOCKER
    DOCKER = ("sudo", "-n", "docker") if sudo else ("docker",)


def docker(*args, **kwargs):
    return run(*DOCKER, *args, **kwargs)


def clean_env():
    """Do not inherit any other Compose project's configuration or API key."""
    return {
        k: v for k, v in os.environ.items()
        if not k.startswith("COMPOSE_") and k not in ("OMDB_API_KEY", "PORT", "CINEMA_DOCKER_SUDO")
    }


def compose_config(project, image, media, bind_ip, port):
    """A standalone Compose file with managed persistent data and photo volumes."""
    return {
        "name": project,
        "services": {
            "app": {
                "image": image,
                "ports": [{"target": 8080, "published": str(port), "host_ip": bind_ip}],
                "environment": {
                    "APP_BIND": "0.0.0.0:8080",
                    "MEDIA_DIR": "/media",
                    "DATA_DIR": "/data",
                    "PHOTO_DIR": "/photos/photo-albums",
                    "COOKIE_SECURE": "false",
                    "OMDB_API_KEY": "${OMDB_API_KEY:-}",
                },
                "volumes": [
                    {"type": "bind", "source": str(media).replace("$", "$$"), "target": "/media",
                     "read_only": True, "bind": {"create_host_path": False}},
                    {"type": "volume", "source": "data", "target": "/data"},
                    {"type": "volume", "source": "photos", "target": "/photos"},
                ],
                "restart": "unless-stopped",
                "read_only": True,
                "tmpfs": ["/tmp"],
                "security_opt": ["no-new-privileges:true"],
                "cap_drop": ["ALL"],
            },
        },
        "volumes": {"data": {}, "photos": {}},
    }


def password_valid(password):
    return len(password) >= 12 and not any(c in password for c in "\r\n\x00") and len(password.encode()) <= 1024


def open_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def write_new(path, body, mode=0o600):
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, mode)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(body)


def compose(directory, *args, **kwargs):
    return run(
        *DOCKER, "compose", "--project-directory", str(directory),
        "-f", str(directory / "compose.yaml"), "--env-file", str(directory / ".env"),
        *args, env=clean_env(), **kwargs,
    )


def install(directory, media, port, bind_ip, password, image=None, omdb_key="", test=False):
    """Use only a brand-new installation directory and unique Compose project."""
    if not password_valid(password):
        raise ValueError("Parents password must contain 12+ characters and at most 1024 bytes.")
    if omdb_key and not omdb_key.isalnum():
        raise ValueError("OMDb key must be alphanumeric.")
    if media is not None and not media.is_dir():
        raise ValueError("The specified media directory must already exist.")
    # mkdir(exist_ok=False) also rejects existing symlinks and protects prior installs.
    directory.mkdir(parents=True, exist_ok=False)
    if media is None:
        media = directory / "media"
        media.mkdir(mode=0o755)
    project = "family-cinema-" + secrets.token_hex(6)
    build_image = image is None
    image = image or project + ":local"
    config = compose_config(project, image, media, bind_ip, port)
    write_new(directory / ".env", "OMDB_API_KEY=" + omdb_key + "\n")
    write_new(directory / "compose.yaml", json.dumps(config, indent=2) + "\n")
    try:
        if build_image:
            docker("build", "-t", image, str(ROOT))
        elif subprocess.run((*DOCKER, "image", "inspect", image), stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL).returncode:
            docker("pull", image)
        if test:
            # Silent generated color clip only; no host FFmpeg or personal media needed.
            with (media / "sample.mp4").open("wb") as fixture:
                docker("run", "--rm", "--network", "none", "--entrypoint", "ffmpeg", image,
                    "-loglevel", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=20",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-movflags",
                    "frag_keyframe+empty_moov", "-f", "mp4", "pipe:1", stdout=fixture)
        # Compose creates fresh volumes, then the short-lived initializer assigns
        # their ownership to the application's unprivileged UID/GID. No sudo or
        # changes to ownership of host directories are needed.
        compose(directory, "create", "--no-build", "--pull", "never")
        docker(
            "run", "--rm", "--network", "none", "--read-only", "--user", "0:0",
            "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "FOWNER",
            "--mount", f"type=volume,source={project}_data,target=/data",
            "--mount", f"type=volume,source={project}_photos,target=/photos",
            "--entrypoint", "/bin/sh", image, "-c",
            "chown 10001:10001 /data /photos && chmod 700 /data /photos",
        )
        compose(directory, "run", "--rm", "--no-deps", "-T", "--pull", "never",
                "app", "set-password", "--stdin", input=password + "\n", text=True)
        compose(directory, "up", "-d", "--no-build", "--pull", "never", "--wait", "--wait-timeout", "120")
        base = f"http://127.0.0.1:{port}"
        if test:
            env = dict(clean_env(), PORT=str(port), CINEMA_DOCKER_SUDO="1" if DOCKER[0] == "sudo" else "0")
            run(sys.executable, str(ROOT / "scripts/smoke.py"), base, env=env, cwd=directory)
            run(sys.executable, str(ROOT / "scripts/container_check.py"), "--existing-password-stdin",
                env=env, cwd=directory, input=password + "\n", text=True)
            # Verify the documented backup procedure with the same unprivileged
            # service identity; the archive must contain both persistent volumes.
            compose(directory, "stop", "app")
            with tempfile.TemporaryFile() as backup:
                compose(directory, "run", "--rm", "--no-deps", "-T", "--pull", "never",
                        "--entrypoint", "tar", "app", "-C", "/", "-czf", "-", "data", "photos",
                        stdout=backup)
                backup.seek(0)
                with tarfile.open(fileobj=backup, mode="r:gz") as archive:
                    names = set(archive.getnames())
                    if "data/library.sqlite3" not in names or "photos/photo-albums" not in names:
                        raise ValueError("Database and photo volumes were not included in the backup.")
            print("Fresh-install deployment, persistence and backup checks passed.")
        else:
            host = f"[{bind_ip}]" if ":" in bind_ip else bind_ip
            display = "127.0.0.1" if bind_ip in ("0.0.0.0", "::") else host
            print(f"Family Cinema installed: http://{display}:{port}/")
            print(f"Installation folder: {directory}\nMovie folder: {media}")
            print(f"Manage from {directory} with docker compose; data and photos use persistent named volumes.")
    finally:
        if test:
            # Only remove the unique, disposable test project and its own image.
            try:
                compose(directory, "down", "--volumes", "--remove-orphans")
            finally:
                if build_image:
                    subprocess.run((*DOCKER, "image", "rm", image), check=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=Path.home() / "family-cinema",
                        help="New installation directory; must not already exist.")
    parser.add_argument("--media-dir", type=Path, help="Existing read-only media directory (default: installation/media).")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--bind", default="127.0.0.1", help="Host IP; default is local-only. Use 0.0.0.0 for trusted LAN.")
    parser.add_argument("--image", help="Use a specific published or already-built image instead of building source.")
    parser.add_argument("--omdb", action="store_true", help="Prompt privately for an optional OMDb API key.")
    parser.add_argument("--sudo-docker", action="store_true", help="Use sudo -n docker on hosts requiring it.")
    parser.add_argument("--test", action="store_true", help="Install, fully verify, and remove a disposable deployment.")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("port must be between 1 and 65535")
    try:
        bind = str(ipaddress.ip_address(args.bind))
    except ValueError:
        parser.error("--bind must be a literal IPv4 or IPv6 address")
    if args.test and (args.media_dir is not None or args.omdb or bind != "127.0.0.1"):
        parser.error("--test always uses isolated synthetic media, no OMDb key, and loopback")
    try:
        configure_docker(args.sudo_docker)
        docker("info", stdout=subprocess.DEVNULL)
        docker("compose", "version", stdout=subprocess.DEVNULL)
        if args.test:
            with tempfile.TemporaryDirectory(prefix="family-cinema-test-") as temp:
                install(Path(temp) / "install", None, open_port(), "127.0.0.1",
                        secrets.token_urlsafe(24), args.image, test=True)
        else:
            directory = args.directory.expanduser().absolute()
            if directory.exists() or directory.is_symlink():
                raise ValueError("Installation directory already exists; choose a new directory.")
            media = args.media_dir.expanduser().resolve() if args.media_dir else None
            password = getpass.getpass("New Parents password (12+ characters): ")
            if password != getpass.getpass("Confirm Parents password: "):
                raise ValueError("Passwords do not match.")
            key = getpass.getpass("Optional OMDb API key: ").strip() if args.omdb else ""
            install(directory, media, args.port, bind, password, args.image, key)
    except (OSError, ValueError, subprocess.CalledProcessError) as error:
        print(f"Installation failed: {error}", file=sys.stderr)
        if not args.test:
            print("Any created installation files were preserved. Inspect the directory and Docker Compose logs; "
                  "the installer will not overwrite an existing installation.", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
