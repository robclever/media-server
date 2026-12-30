# Custom Plex · Family Cinema

A Rust media server for a home DVD library, with a TV-friendly web interface, anonymous **Baby** access, and password-protected **Parents** access. Run it locally or deploy the Docker image on a Raspberry Pi with a 64-bit OS.

This is a standalone Plex-like application. It does not use official Plex clients or Plex accounts.

## Two interfaces

- **TV / projector (default):** open the server's ordinary root URL `/`. It opens in the approved-only Family library, with one left/right scrolling shelf, folders, search, a Continue watching filter, and remote-friendly playback. Portrait phones automatically use a two-column poster grid with vertical scrolling and a compact menu. TV cards fit the visible browser width and height (including browser zoom); the Fullscreen control appears when the device supports the Web Fullscreen API. Physical optical zoom and browser chrome remain controlled by the projector. Select Parents explicitly to unlock the full library.
- **Desktop / management:** choose **Desktop & photos** in the TV header or open `/desktop`. The original Baby, Parents, Photo Album, slideshow, scanning, approvals, ratings, folder and cover management remain here. Select **TV view** to switch back.
- Both use the same backend and shared resume positions; the TV view does not add a new database or weaken parental controls. It begins in Family mode even if a desktop session cookie is already present.


## Project documentation

- [Architecture](docs/ARCHITECTURE.md): Rust configuration and startup, shared state, runtime components, request flow, persistence, filesystems, authentication, and deployment design.
- [HTTP API](docs/API.md): routes, access rules, payloads, responses, and status codes.
- [Development guide](docs/DEVELOPMENT.md): repository map, documentation conventions, verification, and feature-development checklists.
- [DVD and Blu-ray ripping tools](scripts/ripping/README.md): scan discs, rip and convert movies, and publish them to the Pi library.
- Rust API documentation: run `RUSTDOCFLAGS="-D warnings" cargo doc --locked --no-deps --document-private-items`, then open `target/doc/custom_plex/index.html`.

Rustdoc is the primary code-reference tool for this project. It understands Rust modules and types directly and is checked by CI. Doxygen is not required.

## Requirements

| Component | Required? | What it does |
| --- | --- | --- |
| 64-bit host: Linux (AMD64 or ARM64, including a 64-bit Raspberry Pi), or macOS with Docker Desktop | Yes | Runs the media server. The server is supported on Linux containers; the installer is designed for Linux/macOS and is not tested on native Windows. |
| [Docker Engine + Compose plugin](https://docs.docker.com/engine/install/) or [Docker Desktop](https://docs.docker.com/desktop/) | Yes | Builds and runs the application. Verify `docker info` and `docker compose version` work for your account. Docker access is privileged; use a trusted administrator account. |
| Python 3.9+ and Git (or a downloaded repository source archive) | Yes for the fresh installer | Runs the setup and deployment tests. The running Docker container does not need a host Python or Git installation. |
| Storage and your own authorized media | Yes for playback | A mounted, readable folder of compatible videos (MP4/H.264/AAC recommended), and enough local disk for the image, database, covers and photos. An empty movie library is supported. |
| HTML5 video-capable browser on phone, computer, TV/projector | Yes | No separate Plex account, subscription or TV app is required. Actual playback capabilities depend on the device and codecs. |
| Internet connection | During installation/build | Downloads base images, Rust dependencies and OS packages, or a published container image. Local playback works offline. |
| [Tailscale](https://tailscale.com/download) | Optional, recommended for private remote access | Install on the host and authorized client devices, or configure an authorized subnet router. No public port forwarding. A shared tailnet is not required for ordinary local LAN use. |
| [OMDb API key](https://www.omdbapi.com/apikey.aspx) | Optional, for IMDb audience and Metacritic critic scores | Obtain your own key (free tier subject to provider limits). OMDb supplies IMDb rating and Metascore; no IMDb account, scraping, or IMDb subscription is required. Missing scores never block playback. Movie title/year is sent to OMDb only when configured. |

**Rating matching:** Exact normalized movie titles and a supplied release year take priority. A fallback searches cleaned titles and distinctive words, ignoring only technical release tags and minor article/spelling differences. Typos without a release year require corroboration from the locally probed runtime. Multiple exact-name releases are resolved only when one runtime is within 3 minutes and all other known runtimes differ by at least 8 minutes; otherwise ratings stay blank. If search is missing or ambiguous, OMDb’s direct title lookup may resolve an exact title only when the local and provider runtimes agree within one minute, any supplied year agrees, and no known alternative has a similarly plausible runtime (up to 20 same-title alternatives checked). Parenthesized title numbers are preserved; an “Original” annotation requires the earliest exact-name release in a complete search. Discs/episodes, sequel-number conflicts, incomplete results and unresolved alternatives are never assigned a guessed score. The optional background worker retries previously unmatched cached titles once after a matcher upgrade, retains existing verified IDs, and bounds provider requests. Media bytes are never sent to OMDb.
| FFmpeg, MakeMKV and an optical drive | Optional, for ripping/converting on another machine | FFmpeg is already included in the Docker image for thumbnails; install the host tools only if you want to use the [ripping scripts](scripts/ripping/README.md) on authorized discs. |
| Rust toolchain, C compiler, Node.js/npm, Playwright and host FFmpeg | Optional, development only | Needed for native development and browser tests, not the Docker installation. See [development guide](docs/DEVELOPMENT.md). |
| OpenSSH client/key, Python 3.9+ on the target and remote Docker permissions | Required for workstation-to-server deployment | SSH key authentication, verified host key, and Docker access (optional passwordless sudo for Docker). Not needed for direct-host setup. |
| Spotify account or compatible remote-playback receiver | Optional, for supported slideshow music/casting | The core movie and photo experience does not require these services/devices. |

**Security:** Baby/Family and Photo Album are accessible to anyone who can reach the server. Parents uses a separate password. This is a private household server; plain HTTP is not suitable for exposure to the public internet.

## Quick start: new user (recommended)

### Choose your deployment workflow

The primary workflow builds the Linux container on a **workstation** and deploys it over SSH onto a separate Docker host (typically a 64-bit Raspberry Pi). A direct host install is also supported. The installer never runs inside the deployed image.

| Workstation / target | Where to run the installer | Support |
| --- | --- | --- |
| macOS → Raspberry Pi or Linux server | Mac Terminal, from the source checkout | Primary workflow; Docker Desktop builds the target image. |
| Linux → Raspberry Pi or Linux server | Linux terminal, from the source checkout | Same Python/SSH workflow. Install Docker, OpenSSH and Python; for cross-architecture builds, configure Docker Buildx/QEMU for the target platform. |
| Windows → Raspberry Pi or Linux server | WSL2 Linux terminal with Docker Desktop WSL integration | Recommended Windows workflow; use OpenSSH and Python inside WSL. Native Windows orchestration receives Python unit tests, but full Docker/SSH deployment on native Windows is not yet verified. |
| Mac/Linux desktop or Pi hosting itself | Terminal on the host, direct installation | Alternative; builds/runs the image locally. For a headless Pi, connect over SSH and run there. |
| Phone, TV/projector, desktop used only for watching | No installer; open the server URL | Any supported HTML5 browser. |

#### Option A: Workstation → Raspberry Pi (recommended)

**On the Pi:** install a 64-bit OS (check `uname -m` reports `aarch64`), Python 3.9+, Docker Engine and Compose, and enable SSH. Mount your movie drive at a stable path if using one. Establish SSH key authentication from the workstation and verify the Pi's SSH host key; ensure the deployment account can run Docker or has passwordless sudo for Docker.

**On the Mac, Linux workstation or WSL2 terminal:** install Python 3.9+, Git, OpenSSH client, Docker/Buildx and start Docker. Check that the workstation can connect to the Pi:

```sh
ssh PI_USER@PI_ADDRESS
# Verify Docker on the Pi, then exit to return to the workstation.
sudo docker info
sudo docker compose version
exit
```

Back **on the workstation**:

```sh
git clone https://github.com/robclever/media-server.git
cd media-server
python3 scripts/install_pi.py \
  --host PI_USER@PI_ADDRESS --key "$HOME/.ssh/YOUR_PI_KEY" \
  --directory "~/family-cinema" --media-dir "/path/on/pi/to/movies" \
  --bind PI_LAN_IP --sudo-docker --omdb
```

Replace all uppercase placeholders, including `PI_LAN_IP`, and use the actual media path on the Pi. Omit `--media-dir` to create a new empty movie folder, `--omdb` if you don't want ratings, `--sudo-docker` if the SSH account has Docker access without sudo, and `--key` if an SSH agent or default identity is already configured. Use a trusted LAN or tailnet IP for `--bind`; the default is loopback only.

The script detects the target architecture (ARM64 or AMD64), builds that Linux image **on the workstation**, transfers it to the target Docker engine over encrypted SSH, and creates a brand-new named Docker project, persistent database/photo volumes and configuration on the target. It prompts for the Parents password and optional OMDb key on the workstation without displaying them or putting them in shell history. No source compilation, personal paths, registry account or host FFmpeg installation is required on the Pi. Existing deployment folders are never overwritten.

After completion, open `http://PI_LAN_IP:8080/` on the TV/phone and `http://PI_LAN_IP:8080/desktop` for management. The media and data reside on the Pi, not the workstation.

#### Option B: Direct-host installation (alternative)

Run the following **on the host that will serve Family Cinema**, in a normal terminal. If installing directly on a headless Pi, SSH into the Pi first. Install Docker and Python, start Docker, then:

```sh
git clone https://github.com/robclever/media-server.git
cd media-server
python3 scripts/install_family_cinema.py
```

Add `--sudo-docker` if that host requires passwordless sudo for Docker. By default, open [http://127.0.0.1:8080/](http://127.0.0.1:8080/) and put your movies in `~/family-cinema/media` on the server. Sign in through `/desktop`, scan the library, and approve Family titles. Choose an explicit trusted LAN/Tailscale bind if other devices must access the server.

### Customize the installation

```sh
python3 scripts/install_family_cinema.py \
  --directory "$HOME/my-cinema" --media-dir "/path/to/movies" --port 8080 --omdb
```

- `--directory`: a new installation folder (default `~/family-cinema`); existing folders are never overwritten.
- `--media-dir`: an existing media folder, mounted read-only. Mount external drives at a stable location first.
- `--port`: choose a free port (default 8080).
- `--bind`: defaults to `127.0.0.1` so only the host can connect. To allow trusted devices on your home LAN, explicitly choose `--bind 0.0.0.0` or your host's LAN address and restrict inbound access with the host firewall. Visit `http://HOST_LAN_IP:8080/` from the TV or phone.
- `--omdb`: privately prompts for your own optional OMDb key; stored in the new installation's private `.env` and never in Git. Leave disabled to avoid external lookups.
- `--image`: direct installer accepts a specific compatible published or locally built image; the SSH installer accepts a compatible **local workstation image** and checks its architecture before transferring. Use an actual available version tag or digest, not a placeholder. Authenticate with the registry first if required. For the SSH installer, all directory and network options refer to the target, not the workstation.

**Tailscale setup (optional):** follow the official Tailscale installation steps on your host and authorized clients, sign them into your tailnet, and check the server address with `tailscale ip -4` where the CLI is available. On Linux/Pi, select the server's Tailscale IP using `--bind SERVER_TAILSCALE_IP` if the address is available to Docker. On Docker Desktop or other configurations where a dedicated Tailscale bind is unsupported, use a host bind that your firewall restricts to the trusted LAN/tailnet. Open `http://SERVER_TAILSCALE_IP:8080/` from an authorized client. Never forward the port on your router. Configure your own tailnet access rules; the installer does not create an account or change network/firewall settings.

### Verify the deployment

For the primary workstation-to-Pi workflow, run this **on the workstation**:

```sh
python3 scripts/install_pi.py --host PI_USER@PI_ADDRESS --key "$HOME/.ssh/YOUR_PI_KEY" --sudo-docker --test
```

This builds on the workstation, transfers the image over SSH, verifies a disposable deployment on the Pi and removes the test project. It deliberately uses a free loopback port and never uses your real household database, media, credentials or port.

For a direct-host installation, run the following **from the repository root on a Docker-capable host**, not inside the image:

```sh
python3 scripts/install_family_cinema.py --test
```

The test builds the image (or accepts `--image IMAGE`), chooses an unused loopback port, generates a silent video fixture inside Docker, sets a random password, and checks health, Family and Parents authorization, movie scan/approval, playback byte ranges, seeking, covers, photos, storage, persistence through container recreation, and the paired-volume backup procedure. It removes only its own test containers, volumes and locally built test image. It never uses your household's movie library or passwords, and does not exercise the external IMDb or Tailscale services. The fresh-install and backup tests passed on Docker Desktop on macOS and on a physical ARM64 Raspberry Pi deployed over SSH from a Mac. CI includes Python installer unit tests on macOS, Windows and Linux, and both direct and SSH loopback deployment tests on native Linux AMD64 and ARM64 runners. These tests do not establish that a native Windows Docker environment can run an ARM64 Linux container; full Windows deployment should use WSL2 with Docker Desktop and still needs a real-host test.

### Manage your new installation

Run these commands in the host terminal (or SSH session) on the machine that runs the server, from the **installation directory**, not the source checkout or container. If you deployed from the Mac, SSH into the Pi first. Prefix Docker commands with `sudo` if you installed with `--sudo-docker`.

```sh
cd "$HOME/family-cinema"
docker compose ps
docker compose logs --tail=100 app
docker compose stop
docker compose up -d --wait
docker compose exec app custom-plex set-password
```

Use the actual installation folder if you chose a different one. The password command revokes existing Parents sessions. The generated Compose file is standalone and refers to the image built by the installer; to upgrade, stop the service, back up both named volumes, change the image to a tested new version (or rebuild the same image tag from updated source), then start again. `docker compose down` retains named volumes; **do not use `down --volumes` on your real installation** because it deletes stored database and photos. Back up both volumes together while stopped. The following creates a private archive containing the database and photos (back up the read-only movie directory separately):

```sh
umask 077
docker compose stop app
docker compose run --rm --no-deps -T --entrypoint tar app -C / -czf - data photos > "cinema-backup-$(date +%Y%m%d-%H%M%S).tar.gz"
docker compose up -d --wait
```

Keep the archive and installation configuration private. Use `docker volume ls` to identify the uniquely named `_data` and `_photos` volumes.

For alternative manual bind-mount or source-development setups, see the instructions below. The older `deploy_pi.py` updater is for legacy bind-mounted installations; do not run it against a new named-volume installation.

To update a new SSH-installed server without compiling on the Pi, build and transfer a **new version tag** from the workstation (ARM64 example):

```sh
docker build --platform linux/arm64 -t family-cinema:next .
docker save family-cinema:next | ssh PI_USER@PI_ADDRESS sudo -n docker load
```

Then SSH into the Pi, stop the server and create the paired-volume backup above. In its generated `compose.yaml`, change only the app's `image` value to `family-cinema:next`, retaining the original configuration, project name and volumes. Start with `sudo docker compose up -d --no-build --pull never --wait` (omit sudo if not needed). Keep the previous image and backup until the new service is verified; if a release has a database migration, restore a matching backup before rolling back. This is the manual upgrade workflow for the new installation layout; the first-install script intentionally refuses to overwrite it.

## What works

- Profile chooser, searchable movie shelf, keyboard/remote navigation, and browser video playback.
- Password-free Photo Album profile with named collections, multi-photo uploads, previews, and original downloads.
- Rename movie titles, albums, and photos; move photos between albums; and delete photos or albums with confirmation.
- Compact icon controls with hover and keyboard-focus tooltips on movie and photo-album cards.
- Persistent descriptions for photo albums and individual photos.
- Homepage slideshow from selected albums, with automatic playback, pause, navigation, and fullscreen.
- Shared movie resume positions that survive restarts and deployments.
- Home-profile storage reporting that separates actual Custom Plex file sizes from whole-device capacity, with shared filesystems counted once.
- Baby sees and streams only titles explicitly approved by a parent.
- Parents can browse everything, scan the library, and change Baby approvals.
- Argon2 password hashing, eight-hour sessions, logout, password reset, and login throttling.
- Recursive library scans on startup and on demand; approvals and accounts persist in SQLite.
- Byte-range video streaming for seeking, without loading whole movies into memory.
- Docker Compose with persistent data, read-only media, health checks, and automatic restarts.
- GitHub Actions configuration for Rust checks, native AMD64/ARM64 container tests, and versioned image publishing.

DVD and Blu-ray ripping plus offline conversion are available through the local command-line tools in `scripts/ripping/`. Live server transcoding, online poster lookup, external subtitles, a native TV app, and internet-facing deployment are not included. Titles come from filenames; covers use uploaded images, matching local artwork, or automatically extracted movie frames.

## Quick start: local Rust development

Install [Rust through rustup](https://rustup.rs/). The repository pins Rust 1.96.0 and includes `Cargo.lock`. Rustup installs the pinned toolchain when you first run Cargo. A native C compiler is required for bundled SQLite; on macOS use Xcode Command Line Tools, or on Debian install `build-essential`.

From this project's directory:

```sh
cp .env.example .env
mkdir -p media data
# Copy your prepared video files into media/.
cargo run --locked -- set-password
cargo run --locked
```

The password command prompts twice, without displaying the password. Use at least 12 characters. There is no default password and no browser-based account bootstrap. Run the same command to reset a forgotten password; it invalidates every parent session.

Open [localhost:8080/desktop](http://localhost:8080/desktop). Choose **Parents**, enter your password, and use **Add to Baby** on appropriate titles. **Switch profile** signs out; choosing Baby also clears the parent session in that browser.

`.env` is loaded automatically. Stop the local server with Ctrl+C. If Docker is already using port 8080, stop it or run `APP_BIND=127.0.0.1:8081 cargo run --locked` and open port 8081.

## Quick start: local Docker

Install and start Docker Desktop, or Docker Engine with the Compose plugin. Create `.env` from `.env.example` if you have not already done so, then:

```sh
mkdir -p media data
```

**Linux hosts:** before starting the container, give its UID/GID access to the data directory:

```sh
sudo chown -R 10001:10001 data
sudo chmod 700 data
```

Docker Desktop on macOS manages bind-mount ownership differently; the above ownership change is generally unnecessary there. If you later switch between native Rust and Docker on Linux, use separate data directories or adjust ownership for the process that will use the directory.

Then build, start, and choose the password:

```sh
docker compose build
docker compose up -d --no-build --pull never --wait
docker compose exec app custom-plex set-password
```

Open [localhost:8080](http://localhost:8080). The container runs as UID/GID `10001:10001`, with a read-only root filesystem, no Linux capabilities, and no-new-privileges enabled.

Useful commands:

```sh
docker compose ps
docker compose logs --tail=100 app
curl --fail http://localhost:8080/health
docker compose stop app
docker compose up -d --no-build --pull never --wait
docker compose down
```

Stopping or removing the container preserves the host's `data/` and `media/` directories. After changing Rust or web source files, rebuild the image and run the startup command again. Web assets are embedded in the binary.

## Prepare your media

The server reads video files, not physical DVD discs, ISO images, or DVD folder structures. Prepare your DVDs as individual files before copying them into the library.

MP4 with H.264 video and AAC audio is the initial playback target. Verify a sample on your actual TV before converting a large library. The scanner includes `.mp4`, `.m4v`, `.webm`, `.mov`, and `.mkv` files, but listing a file does not guarantee the browser supports its codecs or container. Playback errors appear in the video dialog.

Example conversion, if FFmpeg is installed:

```sh
ffmpeg -i input.mkv -c:v libx264 -crf 20 -preset medium -pix_fmt yuv420p \
  -c:a aac -b:a 192k -movflags +faststart output.mp4
```

This prepares a playable file ahead of time; the server does not transcode during playback. Audio track selection and subtitle preparation are up to your conversion workflow.

The scanner ignores symlinks, preserves approvals by location name and relative file path, and hides removed files after a scan. New paths are unapproved by default. Replacing content at an already approved path retains its approval, so review that approval when replacing files. Only trusted household administrators should have write access to the media directory.

### Rip a DVD or Blu-ray on your Mac

With MakeMKV and FFmpeg installed, run this from the repository root to rip a
Blu-ray and create an MP4:

```sh
python3 scripts/ripping/rip_bluray.py --drive 1
```

Drive `1` is the BU40N Blu-ray drive on the current two-drive setup. The script
selects the largest title and saves the original MKV, a native-resolution MP4,
and a log in a new folder under `scripts/ripping/output/`. Add `--scan` to
list titles without ripping, `--title NUMBER` to select a title, or `--mkv-only`
to skip conversion and preserve original HDR for UHD discs.

See the [one-command Blu-ray guide](scripts/ripping/README.md) for more
options and the [DVD and Blu-ray ripping guide](scripts/ripping/README.md) for
the existing DVD workflow and publishing instructions.

## Add movies step by step

There is **no web upload button**. Copy files into the host media folder, then ask the server to scan it. You do not copy movies into the Docker image, and adding a movie does not require rebuilding or restarting the container.

### 1. Find the correct media folder

- **Manual local setup:** `media/` in your checkout; for the fresh installer, use the directory displayed during installation.
- **Docker on the Pi:** the directory named by `HOST_MEDIA_DIR` in the Pi's `.env`, such as `/mnt/dvd-library`.
- **Native Rust:** the directory named by `MEDIA_DIR`.

`/media` is the path *inside the container*. It maps to the host folder above. `data/` holds the database and is not a place to put movies.

Subfolders are scanned recursively. Give files descriptive, distinct names because the interface derives titles from filenames:

```text
media/
  Finding Nemo (2003).mp4
  Family Favorites/
    Toy Story (1995).mp4
  Parents Movies/
    Example Movie (2020).mp4
```

Folder names do not grant or restrict access. Every newly discovered file needs its own Baby approval, regardless of its folder. Different files with the same filename can produce identical display titles.

### 2. Copy a complete, prepared video

**On your Mac**, use Finder to copy into `media/`, or use Terminal. Replace the source path with your actual video:

```sh
cd /path/to/media-server
cp "/path/to/My Movie.mp4" "media/My Movie.mp4.uploading"
mv "media/My Movie.mp4.uploading" "media/My Movie.mp4"
```

The temporary `.uploading` suffix keeps an incomplete copy out of library scans. Rename it to the supported extension after copying finishes. Choose a new destination name to avoid replacing an existing movie accidentally.

**From your computer to the Pi**, enable SSH on the Pi and use its normal login account. For a new movie, copy into that account's home directory first:

```sh
scp "/path/to/My Movie.mp4" PI_USER@PI_ADDRESS:incoming-movie.mp4
ssh PI_USER@PI_ADDRESS
```

Then **on the Pi**, with `/mnt/dvd-library` already mounted and chosen as `HOST_MEDIA_DIR`:

```sh
sudo install -m 644 "$HOME/incoming-movie.mp4" "/mnt/dvd-library/My Movie.mp4.uploading"
sudo mv "/mnt/dvd-library/My Movie.mp4.uploading" "/mnt/dvd-library/My Movie.mp4"
```

This leaves the staging copy in your Pi home directory; remove it yourself once playback is verified if you want the disk space back. For a library inside your Pi home directory, use that configured path in place of `/mnt/dvd-library` and omit `sudo` where your account already owns the destination.

On Linux, the container's UID 10001 needs read permission on files and execute/traverse permission on each media directory. Mode `644` on a new movie allows reading. For a dedicated newly created library folder, mode `755` allows traversal; existing drive permissions or FAT/exFAT mount options may need a different setup. Do not recursively change permissions on an unrelated shared drive. With the server running, check the mount from inside it:

```sh
docker compose exec app ls -l /media
```

### 3. Scan and verify in Parents

1. Open the server address and sign in as **Parents**.
2. Click **Scan library** and wait for the library-updated message.
3. Search for the filename's title and open it.
4. Confirm video, sound, seeking, and fullscreen work on the TV.

Scans happen on startup and when you click **Scan library**. There is no automatic file watcher. The displayed scan count is the total number of supported media files found, not just newly added files.

### 4. Decide whether Baby can watch it

Use the star icon on a movie card to add it to Baby, then switch to Baby to check that it appears. A filled star means the movie is available to Baby; select it again to revoke approval. Hover over an icon, or move keyboard focus to it, to see its text tooltip. Reopen the Baby library or refresh another device to update its displayed list.

### Rename, replace, or remove movies

- **Rename/move:** change the file on the host, then scan. A different relative path is a new entry and needs approval again, unless that exact path existed previously with a stored approval.
- **Replace at the same path:** the existing approval remains. Revoke Baby approval before replacing content if it should be reviewed again.
- **Remove:** move the file outside the media folder or delete it, then scan. Its card disappears. Stored database entries are retained, so reintroducing the exact same path restores its previous approval.
- **Missing after a scan:** check that the copy completed, its final extension is supported, it is inside the configured folder, it is not a symlink, and the container can read it. Then check whether you are viewing Baby or Parents.

## Homepage slideshow

1. Open **Photo Album** and check **Use in slideshow** on each album you want to include. Choices are shared across devices and survive restarts and deployments. New and existing albums start unselected.
2. Return with **Switch profile**, then choose **Play slideshow** on the homepage.
3. Photos advance every five seconds by default and loop in album creation order, then photo upload order. Use **Pause slideshow** / **Resume slideshow**, **Previous slide**, **Next slide**, or the left/right arrow keys.
4. Select **Enter fullscreen** for a screen-filling player. Fullscreen uses the entire screen for the photo, hides headings, captions, and playback buttons, and keeps a small **×** in the upper-right corner to return to the window. Photos retain their proportions, with black space where necessary. Arrow keys still navigate and Space pauses/resumes. **Close slideshow** stops playback and returns focus to the homepage. Escape uses the browser's normal fullscreen/dialog exit behavior.

The player uses browsing previews (up to 1600 pixels) and can display photo names and descriptions as optional captions. If fullscreen is unsupported or denied, playback remains available in the dialog. Empty selections show instructions; empty albums add no slides. A missing photo shows an error and the player can continue to the next slide. Automatic advances pause while the browser tab is hidden.

On TVs and other short screens, the slideshow window scrolls independently of the page behind it. The playback and fullscreen controls remain pinned to the bottom of the visible window while you browse the options.

**Slideshow options** in the windowed player let you choose 3, 5, 10, 15, or 30 seconds per photo; None, Fade, Slide, or Zoom transitions; and a transition duration of 0.3, 0.6, 1, or 2 seconds. Time per photo sets the interval between advances; transition duration controls the incoming photo animation within that interval. Choices are saved in the current browser, independently of other devices. Exit fullscreen with × to adjust them. Reduced-motion browser preferences disable animation while keeping automatic playback.

**Shuffle and captions:** Choose **Photo order → Shuffle** for randomized passes through the selected photos, without repeats inside a pass or an immediate repeat between passes. Previous moves backward within the current pass. Choose **Captions → Off**, **Brief (3 seconds)**, or **Always**. Captions use the photo name and description, and appear as an overlay in fullscreen when enabled.

**Presets:** Expand **Albums, presets & music** in the windowed player. Choose albums for this playback, enter a preset name, and select **Save new preset**. A preset stores the album combination, timing, effect, transition duration, shuffle, captions, and optional Spotify link. Presets are shared across devices and survive restarts/deployments. Select a saved preset and choose **Load preset** to apply it, **Update preset** to replace it with your current choices, or **Delete preset** to remove only the preset. These album choices do not change the homepage’s default **Use in slideshow** selections. Albums deleted since saving are skipped with a notice. Loading starts a fresh photo pass and preserves the current pause state.

**Spotify music:** Paste a Spotify playlist, album, or track share link in the music field, then use **Open in Spotify**. Save the link with a preset to reuse it. Playback happens separately in Spotify; start, pause, volume, and stop remain under Spotify’s controls. No Spotify login credentials are stored by Family Cinema, no Spotify API/SDK or embedded player is used, and music is not synchronized with slides. Spotify’s [developer policy](https://developer.spotify.com/policy) explicitly excludes synchronization with slideshows. Fullscreen hides the music/preset controls; use × to return to them.

Each opening loads the current selection and album contents. Reopen the slideshow to pick up changes made on another device. Selection and playback are password-free, like the rest of Photo Album.

## Movie resume positions

Playback position is saved about every ten seconds and when playback pauses, the player closes, or the page moves into the background. Reopening the movie starts at the saved position, and the movie card shows the resume time. Watching to within 15 seconds of the end clears the saved position so the next play starts at the beginning.

Resume positions are shared across Baby and Parents and across every device using this server. They are stored in `DATA_DIR/library.sqlite3`, so they survive rescans, container recreation, and deployments that retain the data directory. A database backup includes them.

## Movie cover images

Every movie card has a small picture icon for **Add or change image** and a circular-arrow icon for **Use automatic image**. Hover over an icon, or move keyboard focus to it, to see its text tooltip. Both Baby and Parents may change the image of a movie they can see. Baby cannot view or change images for parents-only movies. Cover changes are shared across devices and do not change a movie's Baby approval.

### Upload an image

1. Open the catalog and find the movie.
2. Select the picture icon with the **Add or change image** tooltip and choose a JPEG, PNG, or WebP from your computer or phone.
3. Wait for the image-saved message. The new image replaces the catalog placeholder or automatic cover.

The maximum upload is 8 MiB, with at most 8192 pixels on either side and a bounded decoding memory budget. Large images that exceed the decoding budget are also rejected. SVG, GIF, and HEIC are not supported; export a JPEG or PNG first. Images are decoded, resized to fit within 640 × 640 pixels, and stored as JPEGs, rather than served as arbitrary uploaded files. The original media directory remains read-only.

### Automatic image selection

When no uploaded image exists, the server checks, in order:

1. An image with the **same filename stem beside the video**, checking `.jpg`, `.jpeg`, `.png`, then `.webp` (lowercase extensions). For example, `Finding Nemo (2003).mp4` can use `Finding Nemo (2003).jpg` in the same directory. This works in each configured storage location; matching names on different drives remain independent.
2. A video frame at approximately 10 seconds, or the beginning if the video is too short.
3. The existing play-symbol placeholder if neither artwork nor a decodable frame is available.

Images are generated on demand as cards enter view, so the first load may take a little time. Work is serialized to limit load on the Pi, with a 20-second timeout per extraction attempt. Results are cached in SQLite. If the video or matching image changes its size or modification timestamp, its automatic cover is refreshed on the next request. Unusable-image/frame results can be retried with **Use automatic image**.

The circular-arrow icon with the **Use automatic image** tooltip deletes the saved cover/cache for that movie and repeats the order above. It does not remove a matching image from the media folder; remove or rename that image yourself if you specifically want a movie frame instead. It never deletes the video. To see another device's image change, refresh the catalog.

FFmpeg is included in the Docker image. For native Rust development, install FFmpeg separately and ensure `ffmpeg` is on the server process's `PATH`; uploads and matching images still work without it, but frame extraction cannot. This feature does not perform playback transcoding or download posters from external services.

Uploaded and generated images live in the `covers` table in `DATA_DIR/library.sqlite3`, so existing data backups include them. Cover records use the movie ID and survive rescans and container recreation. Deleted/removed library entries retain their cached cover if later restored, just as they retain approvals. The schema change is additive.

For an existing Docker deployment, rebuild/pull an image with this feature and recreate the container. Local build:

```sh
docker compose build
docker compose up -d --no-build --pull never --wait
```

## Configure additional storage locations

Set **`MEDIA_SOURCES`** in `.env` to a JSON object mapping stable names to directories. All configured locations are scanned recursively into one library. Parents see a **Location** label on each card to distinguish identical movie titles.

Leave `MEDIA_SOURCES` blank or unset to keep the existing single-folder `MEDIA_DIR` setup. A nonempty value **replaces** `MEDIA_DIR`; include your original folder under the name **`default`** to preserve its existing movie IDs and Baby approvals.

### Native Rust: multiple folders on this computer

Edit `.env` (use paths that actually exist on the machine running Rust):

```dotenv
MEDIA_SOURCES='{"default":"./media","archive":"/Volumes/Archive/Movies","family":"/Volumes/Family Drive/Videos"}'
```

On a Pi running Rust directly, use Linux paths such as `/mnt/archive/Movies` instead of `/Volumes/...`. Spaces in paths work inside the JSON strings. Stop and restart `cargo run --locked` after changing configuration. Startup scans every location; later file additions need **Scan library** in Parents.

### Docker: add a second drive or folder

Docker needs both a **host mount** and an **application location**. Setting a host path in `MEDIA_SOURCES` alone does not make it available inside the container.

1. Mount the drive or network share on the Docker host and confirm its movie folder exists.
2. In the project/deployment directory, copy the supplied example:

   ```sh
   cp compose.storage.example.yaml compose.override.yaml
   ```

   If you already have `compose.override.yaml`, merge the example's volume entry into it instead of overwriting your existing settings. Compose loads this override automatically alongside `compose.yaml`.

3. Edit `.env`, keeping the existing `HOST_MEDIA_DIR` and adding:

   ```dotenv
   HOST_ARCHIVE_DIR=/mnt/archive/Movies
   MEDIA_SOURCES='{"default":"/media","archive":"/media-archive"}'
   ```

   For Docker Desktop on your Mac, `HOST_ARCHIVE_DIR` might be `/Volumes/Archive/Movies` or another existing local folder. The JSON still uses `/media-archive`, because that is the path inside Docker. Docker Desktop must have access to the host folder.

4. Apply and verify:

   ```sh
   docker compose config --quiet
   docker compose up -d --no-build --pull never --wait
   docker compose logs --tail=100 app
   docker compose exec app ls -l /media-archive
   ```

   Use an image containing this feature: rebuild with `docker compose build` first if you still have an older local image. `docker compose restart` alone does not apply changed environment variables or mounts.

5. Sign in as Parents. Both locations appear together; newly discovered movies remain parents-only until you approve them. Use **Scan library** after subsequent file copies.

The example mount is read-only and sets `create_host_path: false`, so a mistyped or missing host folder fails deployment instead of being silently created. This does not detect a disconnected drive whose empty mount-point directory still exists; verify that external storage is mounted before starting/scanning.

### Add a third location or a mounted network share

Mount SMB/NFS storage on the host OS first; this app accepts filesystem paths, not `smb://` URLs or network-share credentials. Mount configuration and credentials remain with the host OS.

Add another item under `services.app.volumes` in your override, alongside the archive entry:

```yaml
      - type: bind
        source: /mnt/family-share/Movies
        target: /media-family
        read_only: true
        bind:
          create_host_path: false
```

Then extend the same `.env` value:

```dotenv
MEDIA_SOURCES='{"default":"/media","archive":"/media-archive","family":"/media-family"}'
```

Run the apply/verify commands again. Repeat this pattern for more locations, with a unique source name and container target for each. Keep the SQLite `DATA_DIR` on a local writable filesystem even when movies live on a network share. For a published-image deployment, copy `compose.storage.example.yaml` to the Pi as well, or create the override using the example above.

### Location names, availability, and existing approvals

- Names may contain letters, digits, underscores, and hyphens. Keep them stable: a movie is identified by **location name + relative file path**, not list order. Identical filenames on different locations have independent approvals.
- Keep `default` attached to the original library when upgrading. The database migration preserves its movie IDs and approvals automatically. Back up the data directory before the first upgrade; an older binary cannot use the new multi-location schema, so rollback requires the matching pre-upgrade backup.
- Renaming a location creates separate entries that start unapproved. Removing a location hides its movies and blocks streaming; it does not delete video files or their saved approvals. Re-adding the same name and relative paths restores those approvals.
- Changing the folder behind an existing name retains approvals for matching relative paths. Use a new name for unrelated content, or review approvals before switching the folder.
- Every configured folder must exist and be readable at startup. Duplicate or nested/overlapping roots are rejected to prevent double indexing. A scan that encounters an unreadable/missing folder fails without committing a partial library; restore the folder or remove its configuration and recreate the container. Check logs for startup errors. A previously listed unavailable movie cannot play until its file returns.
- No location-management web form or automatic drive discovery is provided. Configuration changes require a server restart/container recreation; ordinary new movies only require a scan.

## Photo Album

Choose **Photo Album** on the profile screen. No password is required to view albums, create collections, or upload photos; anyone who can reach the server on your home network has this access. Movie approvals and Parents authentication remain separate.

1. Enter a collection name (for example, “Summer at the lake”) and choose **Create album**.
2. In the album, select one or more pictures with **Add photos**, then choose **Upload selected photos**. Keep the page open until it reports how many were saved. Failed files are listed individually; successful uploads remain saved.
3. Select a photo to open its larger preview. Use **Previous** / **Next** to browse and **Download original** to retrieve the unchanged upload.
4. Choose **All albums** to return to the collections, or **Switch profile** to return home.

### Manage names, descriptions, albums, and photos

- In **Parents**, use the pencil icon on a movie card to rename its title. The display title is stored in the database and remains after rescans; the video filename is unchanged. Baby sees the renamed title after the movie is approved.
- In **Parents**, use **Move to folder** on each episode card. Enter the same folder name to group episodes together, then open the folder from the movie shelf. Clear the name to return an episode to the main shelf. The Baby profile only displays folders containing approved titles, and shows only those approved titles inside.
- In **Parents**, choose **Add or change folder image** on a folder card to upload JPEG, PNG, or WebP artwork. Use **Remove folder image** to return to the folder icon.
- Album cards have small rename, description, and trash icons along their lower edge. Hover over an icon, or move keyboard focus to it, to see its text tooltip. Renaming changes the display name. The description icon opens a multiline field for up to 2,000 characters. Deleting an album asks for confirmation and permanently removes the album, every photo in it, and each stored original/preview/thumbnail.
- Open a photo to find an always-visible **Photo description** field below the picture. Enter up to 2,000 characters and choose **Save description**; the saved text returns whenever that photo is opened. Small rename, plus/move, and trash icons remain at the bottom of the preview. Rename changes its display title without renaming the stored file. Move opens the available album list; the most recently opened, created, uploaded-to, or moved-to album is offered first. The current album is omitted.
- Deleting a photo asks for confirmation and permanently removes its original plus generated browsing images. These deletions do not have an in-app trash or undo. Back up the photo storage and database together.

Photo and album management remains password-free, matching the Photo Album profile. Anyone who can reach the server on the trusted home network can rename, move, or permanently delete photos and albums.

### Home storage usage

The profile chooser shows used, available, and total space across the app database, configured movie locations, and photo storage. Locations on the same filesystem are counted once, so the Passport movie and photo folders do not inflate the total. The per-volume line identifies which configured area contributed each capacity figure. This is filesystem capacity rather than the exact byte size of indexed media; unrelated files on the same drive are included.

Supported uploads: JPEG, PNG, and WebP, up to **24 MiB per file**, at most **8192 pixels per side**, within the decoder's memory limit. iPhone HEIC/HEIF and Live Photo videos are not supported: export pictures as JPEG first, or use the iPhone Camera's **Most Compatible** format for future photos. Animated files produce a still preview. EXIF orientation is applied to previews; originals retain their original bytes and metadata. Do not upload files you do not want other users of this server to download.

Originals, previews (up to 1600 pixels), and thumbnails (up to 400 pixels) are saved to disk; album names, descriptions, and photo records are stored in `DATA_DIR/library.sqlite3`. Descriptions stay associated with the photo or album without modifying the original image file. Uploads are processed one at a time per browser, and decoding shares a single work slot with movie cover generation to limit Pi memory use. Albums survive restarts and deployments. Automatic imports from existing directories, deduplication, and a slideshow are not included.

### Photo storage locations

| Run mode | Photo storage |
| --- | --- |
| Native Rust | `DATA_DIR/photo-albums`, or the exact directory set with `PHOTO_DIR` |
| Local Docker Compose | `HOST_DATA_DIR/photo-albums` by default |
| Pi deployment script | `/mnt/dvd-library/Custom-Plex-Photos/photo-albums` by default |
| Docker with an explicit location | `photo-albums/` inside the existing folder named by `HOST_PHOTO_DIR` |

The Pi deployment script requires `/mnt/dvd-library` to be mounted before it selects the default external folder. It checks writes as the container user before stopping the existing server. It saves `HOST_PHOTO_DIR` to the Pi's `.env` on successful deployment and respects an existing nonempty setting on subsequent runs. It never falls back to the SD card when this drive check fails. Movie mounts remain read-only; photo storage has its own writable mount.

To use another location, create it on the Pi, make it writable by UID/GID `10001`, and set an absolute host path in your existing Pi installation's `.env`:

```dotenv
HOST_PHOTO_DIR=/mnt/another-drive/Family-Photos
```

Then deploy using `python3 scripts/deploy_pi.py` on the Mac. For manual Compose updates, set `HOST_PHOTO_DIR` explicitly to use the external drive; the external default is applied by the deployment script. Docker's bind mount requires the host folder to exist. Changing a path does not migrate existing uploads: stop the app, copy the entire `photo-albums` directory to the new location, retain the database, update the configuration, and restart. Keep the old copy until you verify the albums.

### Prepare the Pi photo drive

For the manual bind-mount installation only, upload storage must be writable by the container's UID/GID `10001:10001`. The fresh installer uses managed volumes and does not need this step.

For an external drive formatted as exFAT, permissions are set by mount options rather than `chown`. Inspect the mount with `findmnt -no SOURCE,TARGET,FSTYPE,OPTIONS YOUR_MOUNT_PATH`. On your own Pi, back up `/etc/fstab` before making changes, and edit only the correct existing entry for your own drive. A suitable example is `uid=YOUR_USER_ID,gid=10001,fmask=0002,dmask=0002` if that policy matches your desired access. Verify with `sudo findmnt --verify --verbose`, and stop the service and other users of the disk before remounting. Never force-unmount a busy drive. On ext4, ordinary ownership/permissions can be used instead.

Ensure the mount is active and the photo directory exists before restarting. For the legacy updater, pass your own host, key and directory explicitly; the helper verifies container write access before stopping the existing server. Do not copy another machine's UUID or mount configuration.

### Back up albums

Back up **both** the SQLite data directory and the photo storage. The deployment script backs up the database, but does not copy the external photo collection on every update. Stop the service for a consistent paired backup, copy the data directory and the entire external `photo-albums` folder to another device, then restart. Restoring only the database cannot recover missing photo files. Restoring only files cannot recover album membership. Originals may contain location metadata; keep backups private.

Implementation is contained in `src/photos.rs` (schema, storage, validation, and routes), with `web/photos.js` for the interface. `main.rs` only reads the optional photo storage setting.

## Configuration

| Setting | Default | Purpose |
| --- | --- | --- |
| `APP_BIND` | `127.0.0.1:8080` | Native server listening address; Compose sets `0.0.0.0:8080` inside the container |
| `MEDIA_DIR` | `./media` | Single media directory when `MEDIA_SOURCES` is blank; Compose uses `/media` |
| `MEDIA_SOURCES` | blank | JSON object of location names to server-visible paths; overrides `MEDIA_DIR` |
| `DATA_DIR` | `./data` | Native database directory; Compose uses `/data` |
| `OMDB_API_KEY` | blank | Optional private OMDb API key for cached IMDb audience ratings and Metascores |
| `COOKIE_SECURE` | `false` | Set `true` only when serving through HTTPS; secure cookies do not work over ordinary LAN HTTP |
| `HOST_MEDIA_DIR` | `./media` | Compose host directory mounted read-only at `/media` |
| `HOST_DATA_DIR` | `./data` | Compose host directory mounted at `/data` |
| `PORT` | `8080` | Compose published host port |
| `PLEX_IMAGE` | `custom-plex:local` | Locally built image or published version/digest |

Use a local filesystem for the database, not a network share. SQLite uses a rollback journal and transactions. Keep the media drive mounted at a stable path before starting the service.

## Deploy on a Raspberry Pi

### 1. Prepare the Pi

Use a Pi capable of running a **64-bit Linux OS**. Verify `uname -m` reports `aarch64`; 32-bit images are not built. Actual Pi performance and a minimum hardware specification still need hardware testing.

For 64-bit Raspberry Pi OS, follow the official [Docker Engine installation instructions for Debian](https://docs.docker.com/engine/install/debian/), including the Compose plugin. Docker directs 64-bit Pi installations to Debian ARM64 packages. Check that `docker version` and `docker compose version` work. If Docker requires elevated access on your installation, use `sudo` consistently for Docker commands.

Use reliable power, preferably wired networking, and a USB drive for a large library. Mount that drive before starting the application; configure the OS to mount it at boot. Use the Pi's local disk for the database.

### Deploy from source (manual bind-mount alternative)

For first-time setup, use the [fresh installer](#quick-start-new-user-recommended) directly on the prepared Pi. The following is an alternative manual bind-mount deployment. Complete **Prepare the Pi** above first. No Rust installation is needed on the Pi: Docker builds the Rust binary.

**On your Mac**, package only the source/build files and send them to the Pi. This excludes your local password database, `.env`, videos, and build output:

```sh
cd /path/to/media-server
tar -czf /tmp/custom-plex-source.tar.gz \
  --exclude='scripts/ripping/output' --exclude='*/__pycache__' \
  Cargo.toml Cargo.lock rust-toolchain.toml Dockerfile .dockerignore \
  compose.yaml compose.storage.example.yaml .env.example README.md src web scripts tests docs .github
scp /tmp/custom-plex-source.tar.gz PI_USER@PI_ADDRESS:custom-plex-source.tar.gz
ssh PI_USER@PI_ADDRESS
```

**On the Pi**, for a first deployment into a new directory:

```sh
mkdir -p "$HOME/custom-plex"
tar -xzf "$HOME/custom-plex-source.tar.gz" -C "$HOME/custom-plex"
cd "$HOME/custom-plex"
cp .env.example .env
mkdir -p media data
chmod 755 media
sudo chown 10001:10001 data
sudo chmod 700 data
docker compose build
docker compose up -d --no-build --pull never --wait
docker compose exec app custom-plex set-password
docker compose ps
curl --fail http://localhost:8080/health
hostname -I
```

Keep the default `PLEX_IMAGE=custom-plex:local`. This first deployment stores movies in `$HOME/custom-plex/media` and the database in `$HOME/custom-plex/data`. To use a USB drive, mount it first and edit `HOST_MEDIA_DIR` in `.env` to its absolute library path before startup. After changing a mount setting, run the startup command again to recreate the container with the new mount. Switching media roots while keeping the database preserves approvals for matching relative paths; review them when changing libraries.

The health command should print `ok`; Compose should report the container as healthy. Use the Pi's home-network address from `hostname -I` (not a Docker bridge address) to open `http://<pi-ip>:8080` on your TV. Follow **Add movies step by step**, using your chosen host library path. Continue with **Open it on the TV** below; the published-image steps are an alternative, not additional steps required for this source deployment.

For later source updates, copy the updated source files without overwriting `.env`, `data/`, or `media/`, back up the database, and run `docker compose build` followed by the startup command. No registry pull is needed for `custom-plex:local`.

### 2. Install the deployment files (published-image alternative)

For this alternative, first create `/srv/custom-plex/` on the Pi (`sudo mkdir -p /srv/custom-plex`). Copy `compose.yaml` and `.env.example` from the release you intend to deploy there, and ensure your deployment account can edit its configuration. Then:

```sh
cd /srv/custom-plex
cp .env.example .env
sudo install -d -o 10001 -g 10001 -m 700 /srv/custom-plex/data
```

Edit `.env` with your actual paths and the published version:

```dotenv
HOST_MEDIA_DIR=/mnt/dvd-library
HOST_DATA_DIR=/srv/custom-plex/data
PORT=8080
PLEX_IMAGE=ghcr.io/YOUR_OWNER/YOUR_REPOSITORY:v0.1.0
COOKIE_SECURE=false
```

Replace the owner/repository/version placeholders with a real published image. No image has been published by this local implementation. The media directory must exist, and UID 10001 must be able to traverse its folders and read its files. Do not change ownership of your entire media drive without considering its other uses.

### 3. First startup: set the parents password

For a private GHCR package, first run `docker login ghcr.io` using an account/token allowed to read the package. Then:

```sh
cd /srv/custom-plex
docker compose pull
docker compose up -d --no-build --pull never --wait
docker compose exec app custom-plex set-password
docker compose ps
curl --fail http://localhost:8080/health
```

The same interactive command resets the password later. For an automated, isolated test, `custom-plex set-password --stdin` accepts one password line on standard input; never commit household passwords or put them in command-line arguments.

**Before an image is published:** copy the full repository to the Pi, keep `PLEX_IMAGE=custom-plex:local`, and run `docker compose build` before startup. This compiles on the Pi and can take longer than pulling an image.

### 4. Open it on the TV

Visit `http://<pi-ip-address>:8080`. `http://raspberrypi.local:8080` also works when the hostname and network discovery are supported by the TV. Reserve the Pi's IP in your router for a stable address.

The TV needs a web browser with HTML5 video support. Arrow keys move between interface controls; Enter activates them. Range sliders retain left/right key handling. The integrated player uses the same controls on TV, mobile and desktop; press OK or move the remote to reveal controls after they fade. A TV without a suitable browser needs a separate browser-capable device.

To play a movie on a TV from your phone, open the movie and open **Playback settings**, then select **Stream to device**. The button appears in browsers with a remote playback picker, such as Safari with AirPlay. Connect the phone and TV to the same network and choose a compatible receiver. For receivers that fetch the movie directly, use an approved title and open the app at a network address the receiver can reach. Unapproved movies require a Parents session.

Sign in as Parents, scan the library, and approve titles. Then switch to Baby and verify playback, seeking, fullscreen, remote navigation, and audio on the actual hardware. The deployment restarts automatically after a Pi reboot when Docker and the storage mounts are available.

### Network and access boundaries

This configuration is for a trusted home network. Anyone who can reach the server can use Baby. Parent authorization is checked on both library and video requests; guessing a hidden movie ID does not grant access. Sessions expire after eight hours and logout revokes them.

Login attempts are limited to ten per minute across the server. State-changing browser requests require a custom header, cookies use `HttpOnly` and `SameSite=Strict`, and responses disable caching. Existing video bytes already delivered to a browser cannot be recalled by revoking an approval.

HTTP does not encrypt credentials. Do not forward port 8080 to the internet. Remote access and HTTPS need a separate reverse-proxy or VPN setup; set `COOKIE_SECURE=true` when HTTPS is configured.

## Tests and GitHub Actions

### Rust integration tests

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets --all-features -- -D warnings
cargo test --locked --all-targets --all-features
```

Tests cover anonymous access, invalid passwords, approval changes, logout, password reset, expiry, throttling, missing request headers, video byte ranges, removed media, persistent approvals after rescanning/reopening, symlink escapes, multiple locations, independent approvals for duplicate filenames, invalid location configuration, and migration from the original database schema. They also cover shared movie resume positions, parent-only progress authorization, completed-movie reset behavior, invalid playback values, album/photo description persistence through moves and restarts, description clearing, and description length/content validation.

These are HTTP integration tests rather than isolated function-level unit tests. That is intentional: the new behavior crosses routing, authorization, SQLite migrations, persistence, and serialization, so exercising the complete request path provides more useful protection. Compact controls, tooltips, and video-element events use the browser test below because Rust tests cannot verify rendered size, hover behavior, or browser media events.

### Browser interaction test

Install the browser-test dependency and Chromium once, then run the isolated test:

```sh
npm ci
npx playwright install chromium
npm run test:browser
```

The Playwright test starts its own server on port `18084` with temporary media, data, and photo directories. It creates a disposable 40-second video and password, checks that movie/album/photo action icons remain at most 36 pixels square, confirms hover tooltips, edits an album description, saves and reopens an individual photo description through its visible field, saves playback from a video event, closes the player, and confirms the next play resumes at the saved time. The temporary directory is removed when the test server exits. FFmpeg must be installed locally; GitHub Actions installs FFmpeg and Chromium automatically.

### Container checks

Against a fresh deployment with no approved movies:

```sh
python3 scripts/smoke.py
```

For the full container check, use **an isolated disposable deployment** containing exactly one generated sample video. `scripts/container_check.py` sets a test password, changes approvals, and recreates the container. Never run it against a household deployment.

Example from the repository root, with Docker and FFmpeg installed:

```sh
mkdir -p /tmp/cinema-check-media /tmp/cinema-check-data
ffmpeg -f lavfi -i color=c=blue:s=320x240:d=1 \
  -c:v libx264 -pix_fmt yuv420p /tmp/cinema-check-media/sample.mp4
# Linux only: sudo chown -R 10001:10001 /tmp/cinema-check-data
export COMPOSE_PROJECT_NAME=cinema-check
export HOST_MEDIA_DIR=/tmp/cinema-check-media
export HOST_DATA_DIR=/tmp/cinema-check-data
export PORT=18080
export PLEX_IMAGE=custom-plex:local
docker compose up -d --no-build --pull never --wait
python3 scripts/smoke.py http://127.0.0.1:18080
python3 scripts/container_check.py
docker compose down
unset COMPOSE_PROJECT_NAME HOST_MEDIA_DIR HOST_DATA_DIR PORT PLEX_IMAGE
```

Use new empty test directories for another run. The full check verifies login, approval, streaming, seeking, resume progress, photo and album descriptions, persistence after container recreation (including a fresh login with the original password), revocation, and logout. Temporary test credentials remain only in the disposable test database.

### Test multiple Docker locations

After building the local image, run:

```sh
python3 scripts/multi_source_check.py
```

This creates its own temporary folders and isolated Compose project on port 18082, checks distinct streams for identical filenames, independent approvals, persistence after recreation, and removal of a location, then removes its test container and folders. Set `MULTI_SOURCE_TEST_PORT` if 18082 is already in use. It uses synthetic file bytes to test routing; the separate playback sample verifies actual video decoding. GitHub Actions runs this check for both container architectures too.

### Enable GitHub Actions

Push this repository, including `Cargo.lock` and `.github/workflows/ci.yml`, to your GitHub repository and enable Actions. No GitHub remote has been configured in this workspace yet.

The **Verify** workflow runs on pushes and pull requests:

1. Rust formatting, Clippy, integration tests, and warning-free private-item rustdoc generation.
2. Container builds and runtime checks on `ubuntu-latest` (AMD64) and `ubuntu-24.04-arm` (ARM64), using a generated sample video.
3. Container recreation checks using persistent host data.
4. A Chromium browser test for compact icons, tooltips, descriptions, and movie resume events.
5. On a `v*` tag, after all tests pass, multi-architecture publication to `ghcr.io/<owner>/<repository>` with version and commit tags.

Native ARM64 runner availability is documented in [GitHub's hosted runner reference](https://docs.github.com/en/actions/reference/runners/github-hosted-runners). GitHub Actions usage depends on your repository and account limits.

Set the Rust and both container jobs as required checks in your branch protection/ruleset. Restrict who may create release tags. The publish job uses `GITHUB_TOKEN` with `packages: write`; no personal publishing token is required. Check package visibility/access before pulling onto the Pi. A release image is published by pushing a tag such as `v0.1.0` after committing and pushing the release's code.

CI builds and tests Linux containers. It cannot establish real TV codec support, remote-control behavior, physical disk reliability, or Pi performance. Publishing an image does not deploy it automatically to the Pi.

## Backups, updates, and rollback

### Deploy updates from your Mac

With Docker Desktop running, Python 3 installed, and SSH access to the existing Pi, run:

```sh
cd /path/to/media-server
python3 scripts/deploy_pi.py --help
```

This legacy helper has maintainer-specific defaults; **always provide your own connection values** when managing an existing deployment. Do not use it for a new install:

```sh
python3 scripts/deploy_pi.py --host PI_USER@PI_ADDRESS \
  --key ~/.ssh/YOUR_PI_KEY --directory /home/PI_USER/custom-plex
```

The Pi needs ARM64 Linux, Python 3, Docker Compose, and passwordless `sudo` for Docker and backups. Before the first Photo Album deployment, follow [Prepare the Pi photo drive](#prepare-the-pi-photo-drive) so the external disk is writable by the container. This script updates an existing installation with a configured `.env` and database; use the first-time setup instructions for a new Pi. Run one deployment at a time.

The script builds the current local source for ARM64, transfers the image and source over SSH, and briefly stops the server for a consistent database backup. It preserves the Pi's `.env`, Compose override files, movies, and configured host data directory. It never calls `set-password`. Images can take several minutes to transfer and load on a Pi 3.

Each run stores a private backup in `/home/PI_USER/custom-plex-backups/<timestamp>` (beside your deployment folder if using another path) and retains the previous Docker image. It waits for Docker's health check before reporting success. If startup fails, it attempts to restart the previous image and Compose configuration, then exits with an error. It does not automatically restore the database: a future incompatible database migration may require restoring the printed backup using the rollback instructions below. Keep backups and old images until you have checked login, catalog images, and playback; remove older ones manually when no longer needed.

#### Verify the update

After the script reports success:

1. Open your Pi server at `http://PI_ADDRESS:8080/` on your home network and refresh the page.
2. Choose **Parents** and sign in with your existing password.
3. Confirm your movies and Baby approvals are present. Play a movie for at least ten seconds, close it, reopen it, and confirm it resumes.
4. On a movie card, use the picture icon to upload artwork, or the circular-arrow icon to return to local artwork or an extracted frame. Baby can change images for approved movies too.
5. Open Photo Album, add descriptions to an album and a photo, refresh the page, and confirm both remain.
6. Switch to **Baby** and confirm only approved movies appear.

For server diagnostics, run from the Mac:

```sh
ssh -i ~/.ssh/YOUR_PI_KEY PI_USER@PI_ADDRESS
```

Then run on the Pi:

```sh
cd /home/PI_USER/custom-plex
sudo docker compose ps
sudo docker compose logs --tail=100 app
curl --fail http://localhost:8080/health
```

Expect a healthy container and `ok` from the health endpoint. If SSH fails, check that the Pi is powered on, connected to your home network, and still has the configured IP. Use `python3 scripts/deploy_pi.py --help` to see connection options. If the script fails, read its error and any printed backup location before retrying; it exits unsuccessfully even if recovery restarted the previous version.

#### Restore a deployment-script backup

The script's `data.tar.gz` contains the **contents** of the data directory, whereas the manual backup below contains a top-level `data` folder. Extract a script backup into an empty data directory, not its parent. On the Pi, substitute the timestamp printed by the script:

```sh
cd /home/PI_USER/custom-plex
BACKUP_DIR=/home/PI_USER/custom-plex-backups/REPLACE_WITH_TIMESTAMP
# Confirm the backup exists before stopping the server.
sudo test -f "$BACKUP_DIR/data.tar.gz" && sudo docker compose stop app
```

For a bind-mounted `/home/PI_USER/custom-plex/data` location, preserve the current database before restoring:

```sh
sudo mv data "data-before-restore-$(date -u +%Y%m%dT%H%M%SZ)"
sudo mkdir data
sudo tar -xzf "$BACKUP_DIR/data.tar.gz" -C data
sudo chown -R 10001:10001 data
sudo chmod 700 data
sudo docker compose up -d --no-build --pull never --wait
```

If `HOST_DATA_DIR` points elsewhere, use that actual directory in these commands. For a version rollback, select the matching previous image printed by the script in `.env` as `PLEX_IMAGE` before startup. Restoring the database restores its password, approvals, and images to the backup date. Reset the password afterward if you need to revoke restored sessions.

### Keep the password through deployments

The Parents password hash is stored in `DATA_DIR/library.sqlite3`, alongside approvals, sessions, and cover images. Docker maps `HOST_DATA_DIR` on the host to `/data` in the container. Rebuilding, updating, or recreating the container retains the password when it uses the same host data directory. Startup never resets the password.

- Run `custom-plex set-password` only for initial setup or an intentional password reset. Do not include it in an update script; it replaces the password and signs out existing sessions.
- Keep your existing `.env` and data directory when copying a new release. Do not replace them with the example configuration or an empty directory.
- For deployments from different checkout folders, set an **absolute** `HOST_DATA_DIR` in `.env`, such as `/home/PI_USER/custom-plex/data` for the existing Pi deployment, or `/srv/custom-plex/data` for the published-image layout. Point it at your existing database directory; changing the setting does not move data automatically. Native runs should likewise keep the same `DATA_DIR`.
- After an update, sign in with the same password. Sessions expire after eight hours; needing to sign in again does not mean the password was lost.

For an existing source deployment, update the source files while preserving `.env`, `data`, and `media`, then run from that deployment directory:

```sh
docker compose build
docker compose up -d --no-build --pull never --wait
curl --fail http://localhost:8080/health
```

Do not repeat the first-time password setup during this update.

### Back up and update safely

Stop the service before copying the database. The commands below use the published-image layout at `/srv/custom-plex`. For the source deployment in `$HOME/custom-plex`, run Compose there and substitute that path for `/srv/custom-plex` in the backup/restore commands. From `/srv/custom-plex`, using its default data path:

```sh
docker compose stop app
sudo tar -czf cinema-data-backup.tar.gz -C /srv/custom-plex data
sudo chmod 600 cinema-data-backup.tar.gz
docker compose up -d --no-build --pull never --wait
```

Move the backup to another device and back up the media separately. The database includes the password hash and session tokens, so keep backups private. Use distinct backup names to retain multiple versions.

For a published-image update, back up first, change `PLEX_IMAGE` in `.env` to the new explicit version or digest, then:

```sh
docker compose pull
docker compose up -d --no-build --pull never --wait
docker compose logs --tail=100 app
curl --fail http://localhost:8080/health
```

Check both profiles and playback afterward. To roll back, select the previous image and restart. If a future release changes the database incompatibly, restore its matching pre-update backup too. The multi-location version automatically migrates the original movie table. To roll back to a pre-migration binary, restore its matching pre-upgrade database backup.

To restore the default data path, stop the service, move the current `data` directory aside, extract the backup into `/srv/custom-plex`, restore ownership to `10001:10001`, and restart. Moving the old directory aside preserves it in case the restore fails. Reset the parents password after restoring to revoke restored sessions.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Cannot connect | Check `docker compose ps`, logs, host port, firewall, and TV network isolation. |
| Port 8080 already in use | Stop the other instance or set a different Compose `PORT` / native `APP_BIND`. |
| Parent login reports unavailable | Run the local `set-password` command against that instance's data directory. |
| Too many login attempts | Wait one minute. Throttling is shared across devices. |
| Empty shelf | Check mount paths, read permissions, scan completion, and Baby approval status. |
| A removed file still appears | Scan again. Scans run automatically only at startup. |
| File will not play | Test an H.264/AAC MP4; prepare incompatible files with FFmpeg. |
| Playback buffers | Check network, storage speed, bitrate, and Pi load. |
| Deploy script reports `PermissionError` for `data/library.sqlite3` | Use the updated deployment scripts and rerun `python3 scripts/deploy_pi.py`. The database check uses `sudo` because the container owns its private directory; keep its permissions intact. |
| SQLite permission error | Ensure UID 10001 owns the host data directory and can write it. |
| Image cannot be pulled | Check image name/tag, package visibility, and registry login; use a local build until a release is published. |
| Local image unexpectedly pulls | Use `--pull never` after building or explicitly pulling the desired image. |
| `.local` address fails | Use the Pi IP address. |

## Validation status

Slideshow architecture refactor (September 27, 2026): `src/photos.rs` now contains only album/photo behavior. `src/slideshow.rs` owns slideshow migrations, default selections, playlist queries, presets, routes, and its browser asset. The photo API returns ordinary album metadata; `/api/slideshow/albums` returns selected IDs separately. All 20 Rust integration tests, six Playwright tests, formatting, Clippy, rustdoc, and diff checks pass. The Pi is deployed and healthy, and a live read-only browser check confirmed the separated APIs and unchanged UI. Deployment backup: `/home/PI_USER/custom-plex-backups/20260927T200407Z`; rollback image: `custom-plex:before-20260927t200407z`.

Small-screen slideshow update (September 27, 2026): all 20 Rust integration tests and six Playwright browser tests pass. The added 960 × 480 test verifies that the slideshow dialog scrolls internally, the page behind it remains fixed, and the sticky playback/fullscreen controls stay inside the visible viewport. The same read-only check passed against the deployed Pi. Deployment backup: `/home/PI_USER/custom-plex-backups/20260927T192802Z`; rollback image: `custom-plex:before-20260927t192802z`.

Shuffle, captions, and presets update (September 27, 2026): all 20 Rust integration tests and five browser tests pass. Formatting, Clippy, JavaScript syntax, diff checks, and warning-free rustdoc generation pass. Presets are verified across server restart and independent browser contexts; shuffle and timed/fullscreen captions are tested with real uploaded photos. The Pi is deployed and healthy, and live browser checks passed for shuffle/caption controls, preset listing, Spotify link validation, and fullscreen exit. Spotify playback is external and is not claimed as tested integration. Backup: `/home/PI_USER/custom-plex-backups/20260927T181235Z`; rollback image: `custom-plex:before-20260927t181235z`.

Slideshow options update (September 27, 2026): all four browser tests pass, including configurable timing, animation effects and duration, browser persistence, and reduced motion. JavaScript syntax and diff checks passed. The Pi deployment is healthy and live Chromium checks passed for the new selectors and fullscreen behavior. Backup: `/home/PI_USER/custom-plex-backups/20260927T175414Z`; rollback image: `custom-plex:before-20260927t175414z`.

Fullscreen follow-up (September 27, 2026): the photo now occupies the entire fullscreen viewport, with headings, captions, and toolbar hidden and a single × exit control overlaid at the upper right. All three browser tests pass, including viewport bounds, hidden controls, keyboard pause, and exit/focus behavior. The Pi is running the update and is healthy; live Chromium verification of the × control and return to the open slideshow passed. Deployment backup: `/home/PI_USER/custom-plex-backups/20260927T070140Z`.

Slideshow update (September 27, 2026): all 19 Rust integration tests and all three Playwright browser tests pass. Coverage includes selection defaults and migration, persistence after restart, validation, playlist membership after moves/deletions, real preview decoding, timed looping, pause/resume, keyboard navigation, native fullscreen, closing directly from fullscreen with focus restoration, and failure handling. Formatting, Clippy with warnings denied, warning-free rustdoc generation, and five deployment-script tests passed. The corrected update was deployed to the physical Pi; container health and live Chromium checks passed for the homepage, playlist endpoint, native fullscreen, close/focus behavior, and album selection controls. Live verification did not change household albums or selections. Actual TV-browser playback remains device-specific and has not been checked. Latest deployment backup: `/home/PI_USER/custom-plex-backups/20260927T065455Z`; rollback image: `custom-plex:before-20260927t065455z`. The pre-feature backup is `/home/PI_USER/custom-plex-backups/20260927T065100Z`, with image `custom-plex:before-20260927t065100z`.

Compact-controls, descriptions, and resume update (September 26–27, 2026): all 17 Rust integration tests pass (seven photo/storage scenarios and ten movie/auth/streaming scenarios), including the added boundary checks documented above. Formatting, Clippy with warnings denied, JavaScript syntax checks, Python script compilation, and the repository diff check pass. The Playwright browser test passes locally in Chromium and covers compact movie/album/photo icons, hover tooltips, interface-driven descriptions and photo upload, playback event saving, and resume seeking against disposable data; GitHub Actions runs the same test. The isolated container check also verifies description and resume persistence after container recreation, but it was not rerun locally for this update. The physical Pi was deployed successfully on September 27, 2026, including the follow-up that exposes an always-visible description field on each individual photo preview. Docker and LAN health checks passed, and the deployed page contains the new **Photo description** field and save control. The latest deployment backup is `/home/PI_USER/custom-plex-backups/20260927T011922Z`, and the rollback image is `custom-plex:before-20260927t011922z`. The existing password, media mounts, and external photo storage were retained.

Photo-management update (September 17–18, 2026): all 15 Rust integration tests passed (six photo/storage scenarios and nine movie/auth/streaming scenarios), along with formatting, Clippy with warnings denied, JavaScript syntax checks, and four deployment-script tests. The isolated Docker check verified movie rename, photo/album rename and move, storage reporting, original-file persistence across container recreation, permanent photo/album deletion, password persistence, covers, streaming, and authorization. Browser checks verified the home storage meter, embedded rename dialogs, album/photo rename, photo-preview action icons, recently used album ordering, moving a photo, updated album counts, and the permanent-delete confirmation. The local port-8080 server was updated after a backup at `backups/before-photo-management-20260917T203500Z/data.tar.gz`; its password account and movie approvals were unchanged.

The update was deployed to the physical Pi on September 18, 2026. Its Passport was remounted with `uid=1000,gid=10001,fmask=0002,dmask=0002`; the previous fstab is `/etc/fstab.before-photo-albums-20260918T010605Z`. Photo storage is `/mnt/dvd-library/Custom-Plex-Photos/photo-albums`. The deployment backup is `/home/PI_USER/custom-plex-backups/20260918T010752Z`, and the rollback image is `custom-plex:before-20260918t010752z`. Docker and LAN health checks passed, the new frontend and storage API responded, and database comparison verified that the password account and movie approvals were unchanged. An end-to-end Pi test created an album, saved and downloaded the unchanged original, generated a thumbnail, and then permanently removed the disposable test album and photo. Actual use from the family's phones and TV remains to be checked.

Cover-image update (September 17, 2026): all eight Rust integration tests and Clippy passed. ARM64 Docker checks verified FFmpeg frame extraction, anonymous image upload for approved movies, persistence across recreation, reset to automatic imagery, and access denial after approval revocation. Browser checks verified Baby's file picker, successful upload and immediate image display, plus automatic cover reset. GitHub Actions runs the extended container checks on its next run; the thumbnail feature was deployed to the physical Pi on September 17, 2026. Docker health and LAN health checks passed, the deployed frontend includes thumbnail controls, and the password account and movie approvals matched the pre-deployment backup. Playback and thumbnail interaction on the physical Pi still need user verification.

The multiple-location update passed all six Rust integration tests, formatting, Clippy, and the isolated ARM64 Docker test for distinct streams, approvals, recreation, and source removal. The running local server was updated after a database backup under `backups/before-multisource-20260916T183703Z/data`. That backup is excluded from Git and Docker build context; retain it for rollback to the original schema. No additional personal storage paths are enabled until you configure them.

Verified locally on September 16, 2026:

- Rust formatting and Clippy with warnings denied passed.
- Original integration scenarios passed, covering the access and streaming cases listed above.
- The release Docker image built and ran as `linux/arm64` on Docker Desktop on Apple Silicon.
- HTTP smoke checks and full container checks passed, including persistence after container recreation.
- Browser checks passed for parent login, approval controls, anonymous Baby access, and requiring credentials again after switching profiles. An eight-second generated H.264/AAC MP4 played successfully.

The local test setup uses port 8080 and a generated `Playback-Test.mp4` in the ignored media directory. If you have not configured that instance’s Parents account, run `docker compose exec app custom-plex set-password`, then sign in, scan the library, and approve the sample to try Baby playback. Keep an existing password when updating. The application has no built-in test password; automated tests use a separate disposable database.

Deployment-script validation: command-line help and Python compilation passed, along with two mocked tests covering an external data directory and recovery after startup failure. These tests are included in GitHub Actions. The reusable script itself has not yet been run end to end against the Pi; the completed deployment used the preceding deployment command.

Not yet verified: actual movie playback on the Raspberry Pi/TV, AMD64 runtime locally, GitHub-hosted workflow execution/image publication, and a production backup restore. The GitHub workflow files are ready, but this workspace has no GitHub remote. No hosted test run or published image is claimed.
