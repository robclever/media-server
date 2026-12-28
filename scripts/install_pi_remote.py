"""Private SSH entry point: install a locally transferred image on the target host."""
import json
from pathlib import Path
import secrets
import sys
import tempfile

from install_family_cinema import configure_docker, install, open_port


def main():
    request = json.load(sys.stdin)
    configure_docker(request["sudo_docker"])
    if request["test"]:
        with tempfile.TemporaryDirectory(prefix="family-cinema-test-") as temp:
            install(Path(temp) / "install", None, open_port(), "127.0.0.1",
                    secrets.token_urlsafe(24), request["image"], test=True)
    else:
        directory = Path(request["directory"]).expanduser().absolute()
        media = Path(request["media"]).expanduser().resolve() if request["media"] else None
        install(directory, media, request["port"], request["bind"], request["password"],
                request["image"], request["omdb_key"])


if __name__ == "__main__":
    main()
