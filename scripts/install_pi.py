#!/usr/bin/env python3
"""Build Family Cinema on a workstation and install it on a new ARM64/AMD64 Linux host over SSH."""
import argparse
import getpass
import ipaddress
import json
from pathlib import Path
import shlex
import subprocess
import sys
import uuid

from install_family_cinema import password_valid, ROOT

REMOTE_SCRIPTS = ("install_family_cinema.py", "install_pi_remote.py", "smoke.py", "container_check.py")
ARCHITECTURES = {"aarch64": "linux/arm64", "arm64": "linux/arm64", "x86_64": "linux/amd64"}


def ssh_command(host, key=None):
    """Use verified SSH host keys and an explicit destination, never personal defaults."""
    if not host or host.startswith("-") or any(c.isspace() for c in host):
        raise ValueError("Specify a valid SSH destination such as user@hostname.")
    args = ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=15"]
    if key:
        args += ["-i", str(key.expanduser())]
    return args + [host]


def remote(ssh, command, **kwargs):
    return subprocess.run(ssh + [shlex.join(command)], check=True, **kwargs)


def transfer_image(ssh, docker, image):
    """Stream a locally built image into the remote Docker engine over SSH."""
    with subprocess.Popen(["docker", "save", image], stdout=subprocess.PIPE) as source:
        try:
            remote(ssh, [*docker, "load"], stdin=source.stdout)
        finally:
            source.stdout.close()
        if source.wait():
            raise subprocess.CalledProcessError(source.returncode, ["docker", "save", image])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True, help="Target SSH destination (e.g. pi@raspberrypi.local).")
    parser.add_argument("--key", type=Path, help="Optional SSH private key; otherwise use agent/default identities.")
    parser.add_argument("--directory", default="~/family-cinema", help="New directory on the target, not the workstation.")
    parser.add_argument("--media-dir", help="Existing movie folder on the target host.")
    parser.add_argument("--port", type=int, default=8080)
    parser.add_argument("--bind", default="127.0.0.1", help="Target-side host IP; explicitly choose LAN/tailnet access.")
    parser.add_argument("--sudo-docker", action="store_true", help="Use passwordless sudo for Docker on the target.")
    parser.add_argument("--image", help="Use a compatible local image (architecture checked) instead of building source.")
    parser.add_argument("--omdb", action="store_true", help="Prompt for your optional OMDb key on the workstation.")
    parser.add_argument("--test", action="store_true", help="Deploy and verify an isolated disposable installation on the target.")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    try:
        bind = str(ipaddress.ip_address(args.bind))
        ssh = ssh_command(args.host, args.key)
    except ValueError as error:
        parser.error(str(error))
    if args.test and (args.media_dir or args.omdb or bind != "127.0.0.1"):
        parser.error("--test uses only isolated synthetic media, no OMDb key, and target loopback")
    if not args.directory.startswith(("/", "~/")):
        parser.error("--directory must be absolute or start with ~/ on the target host")
    if args.media_dir and not args.media_dir.startswith(("/", "~/")):
        parser.error("--media-dir must be absolute or start with ~/ on the target host")
    docker = ["sudo", "-n", "docker"] if args.sudo_docker else ["docker"]
    image = "family-cinema-install:" + uuid.uuid4().hex[:12]
    stage = None
    loaded = False
    built = False
    try:
        subprocess.run(["docker", "info"], stdout=subprocess.DEVNULL, check=True)
        arch = remote(ssh, ["uname", "-m"], capture_output=True, text=True).stdout.strip()
        platform = ARCHITECTURES.get(arch)
        if not platform:
            raise ValueError(f"Unsupported target architecture: {arch}")
        remote(ssh, [*docker, "info"], stdout=subprocess.DEVNULL)
        remote(ssh, [*docker, "compose", "version"])
        # Validate paths on the target prior to the build. No existing install is changed.
        remote(ssh, ["python3", "-c",
                     "import sys; from pathlib import Path; d=Path(sys.argv[1]).expanduser(); m=Path(sys.argv[2]).expanduser() if sys.argv[2] else None; sys.exit('Installation folder exists or media folder is missing') if sys.argv[3]=='0' and (d.exists() or d.is_symlink() or (m is not None and not m.is_dir())) else None",
                     args.directory, args.media_dir or "", "1" if args.test else "0"])
        password = ""
        key = ""
        if not args.test:
            password = getpass.getpass("New Parents password (12+ characters): ")
            if not password_valid(password) or password != getpass.getpass("Confirm Parents password: "):
                raise ValueError("Password is invalid or confirmation does not match.")
            key = getpass.getpass("Optional OMDb API key: ").strip() if args.omdb else ""
            if key and not key.isalnum():
                raise ValueError("OMDb key must be alphanumeric.")
        if args.image:
            inspected = subprocess.run(["docker", "image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", args.image],
                                       capture_output=True, text=True, check=True).stdout.strip()
            if inspected != platform:
                raise ValueError(f"Local image is {inspected}, but the target requires {platform}.")
            subprocess.run(["docker", "tag", args.image, image], check=True)
        else:
            print(f"Building {platform} image for {args.host}", flush=True)
            subprocess.run(["docker", "build", "--platform", platform, "-t", image, str(ROOT)], check=True)
        built = True
        stage = remote(ssh, ["mktemp", "-d", "/tmp/family-cinema-install.XXXXXXXX"],
                       capture_output=True, text=True).stdout.strip()
        if not stage.startswith("/tmp/family-cinema-install."):
            raise ValueError("Unexpected remote staging directory")
        remote(ssh, ["mkdir", "-p", stage + "/scripts"])
        for filename in REMOTE_SCRIPTS:
            with (ROOT / "scripts" / filename).open("rb") as stream:
                remote(ssh, ["sh", "-c", 'cat > "$1"', "upload", stage + "/scripts/" + filename], stdin=stream)
        print("Transferring the image to the target Docker engine over SSH", flush=True)
        transfer_image(ssh, docker, image)
        loaded = True
        # Never send password or API key as CLI arguments or store them in staging.
        payload = dict(test=args.test, directory=args.directory, media=args.media_dir,
                       port=args.port, bind=bind, image=image, sudo_docker=args.sudo_docker,
                       password=password, omdb_key=key)
        remote(ssh, ["python3", stage + "/scripts/install_pi_remote.py"],
               input=json.dumps(payload), text=True)
        if not args.test:
            print(f"Setup complete on {args.host}; open the target's configured address and port {args.port}.")
    except (ValueError, OSError, subprocess.CalledProcessError) as error:
        print(f"Installation failed: {error}", file=sys.stderr)
        return 1
    finally:
        if stage and stage.startswith("/tmp/family-cinema-install."):
            subprocess.run(ssh + [shlex.join(["rm", "-rf", "--", stage])], check=False)
        if args.test and loaded:
            subprocess.run(ssh + [shlex.join([*docker, "image", "rm", image])], check=False)
        if args.test and built:
            subprocess.run(["docker", "image", "rm", image], check=False, stderr=subprocess.DEVNULL)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
