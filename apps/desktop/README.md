# RaceIQ desktop host (macOS and Windows)

This workspace owns the native Tauri window and its supervised compiled Bun
backend. It does not run telemetry or database logic in Rust. See the
[architecture overview](../../docs/architecture/overview.md) for service boundaries.

## Build

Use the root manifest's pinned Bun version, Rust and Xcode on Apple Silicon:

```sh
bun install --frozen-lockfile
bun run desktop:build
```

On Windows, run the same `bun run desktop:build` with Rust and the MSVC build
tools. It runs `bun run build` (the server build) and then
`tauri build --bundles nsis`. Output: a per-user NSIS installer under
`apps/desktop/src-tauri/target/release/bundle/nsis/`, installing
`raceiq-desktop.exe` with the compiled `raceiq.exe` server under `backend/`.

On Linux x64, install the Tauri WebKitGTK prerequisites (`libwebkit2gtk-4.1-dev`,
`libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, `patchelf`) and the
ALSA headers (`libasound2-dev`), and run the same command; it bundles
`tauri build --bundles appimage` under
`apps/desktop/src-tauri/target/release/bundle/appimage/`. linuxdeploy patches
every ELF file in the AppDir, which corrupts the Bun-compiled server, so Tauri
bundles the AppImage without `dist/` and the build script repacks it with the
backend added and re-signs the updater signature.

macOS output: `apps/desktop/src-tauri/target/release/bundle/macos/RaceIQ.app`.
The app bundles `dist/` as its backend resources, including native addons,
workers, catalogs and client assets. Without `APPLE_SIGNING_IDENTITY` the app is
ad-hoc signed. With it, the build signs every backend Mach-O file with Hardened
Runtime (the Bun server also gets `src-tauri/entitlements/backend.plist`) before
Tauri signs the app; `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID` also
notarize and staple it. `APPLE_CERTIFICATE` (base64 `.p12`) and
`APPLE_CERTIFICATE_PASSWORD` import the certificate into a temporary keychain
for CI. The release workflow publishes the notarized app as
`RaceIQ-v<version>-macos-arm64.zip`.

### Release artifacts

The desktop app is the only download on every platform; the server on its own ships
only as the Docker image. Windows publishes `RaceIQ-Setup-v<version>.exe`, Linux
`RaceIQ-v<version>-linux-x86_64.AppImage` plus `.zsync`, and macOS
`RaceIQ-v<version>-macos-arm64.zip`. The Windows and Linux names are the ones the
server used, so installed servers update to the desktop app.

Set `TAURI_SIGNING_PRIVATE_KEY` (and its password) to also emit the updater
`.sig` file. `bun packages/tooling/desktop/collect-artifacts.ts <version>` copies
the current platform's outputs to their release names plus `.sig`, and
`bun packages/tooling/desktop/updater-manifest.ts <version> <download-base-url> <artifacts-dir>`
writes `latest.json` for `darwin-aarch64`, `windows-x86_64` and `linux-x86_64`; it
fails if any archive or signature is missing or does not verify against
`plugins.updater.pubkey`.

The release workflow also runs `packages/tooling/ci/macos-update-smoke.ts`: it builds
an ad-hoc signed v0.0.1 app pointed at a local `latest.json`, launches it, and
installs this release's signed archive through `POST /api/update/apply`, then
waits for the relaunched app to report the new version.

`bun run dev [--onboarding <value>] [--dump <game-id>]` runs the native
debug host against the development servers: Vite serves the dashboard and
overlays, and the host supervises `bun --watch` on the backend
sources. Vite serves production React without devtools so overlays stay smooth
beside a game; client edits reload the whole page. Use `bun run dev:web` for Fast
Refresh, React warnings, and devtools.
Native source changes make the script ask the host to quit gracefully,
then rerun `tauri dev --no-watch`, so restarts leave no stale tray icon or
backend. Each checkout uses its own app identifier, so it runs beside the
installed app and other worktrees. It stores data in the worktree's `data/` directory, like `bun run dev:web`
and `bun run db:seed`, unless `RACEIQ_DESKTOP_DATA_DIR` or `DATA_DIR` is set.
With `--dump <game-id>`, the host launches the unwatched backend with
`--record=<game-id> --dump-only`; raw capture is written to that game's dump
directory. LMU writes shared-memory captures to
`packages/test-fixtures/artifacts/laps/` and received UDP datagrams to
`packages/test-fixtures/artifacts/sessions/`. Packaged and plain `tauri dev`
builds use the compiled `bun run build` backend instead and do not depend on an
externally installed Bun at runtime.

## Navigation

The webview has no browser chrome, so the macOS window gets a compact native
toolbar (`src/titlebar.rs`) in a transparent title bar: borderless Back and
Forward (disabled when there is no history), Dashboard Home (the backend URL the
host opened at launch) and Reload Page beside the traffic lights, and the page
title centred. The app menu's Navigate submenu offers the same actions as ⌘[, ⌘],
⇧⌘H and ⌘R.

## Updates

The host's Tauri updater owns update checks: it reads `latest.json` from the
latest published GitHub release 10 seconds after the backend is ready and every
four hours, and reports each result to the backend, which shows the update
card and the sidebar tile. In desktop mode the backend never polls GitHub; it only
fetches the release notes once for the dialog shown after an update. The card
(`UpdateCard`) shows the download and install steps, and the `latest.json` notes
open in a dialog. Its Install button calls `POST /api/update/apply`, and Settings'
"Check now" calls `POST /api/update/check`. The backend installs and checks
nothing itself: it asks the host over JSON lines on stdout/stdin.

| Direction | Message |
| --- | --- |
| host → backend | `{"type":"raceiq-update-status","version":"X","notes":"…","date":"…"}`, `{"type":"raceiq-update-status","version":null}` or `{"type":"raceiq-update-status","error":"…"}` after every check |
| backend → host | `{"type":"raceiq-update-check"}` from the dashboard's "Check now" |
| backend → host | `{"type":"raceiq-update-install","protocolVersion":1,"version":"X"}` |
| host → backend | `{"type":"raceiq-update-progress","stage":"downloading","percent":N}`, then `"installing"`, or `{"stage":"error","message":"…"}` |

On install the host checks `latest.json` again, refuses a version other than the
one the dashboard offered, downloads and verifies it against
`plugins.updater.pubkey` in `tauri.conf.json`, and reports progress, which the
backend relays as `update-progress` WebSocket notifications. Apply returns once
the host starts installing, or returns the host's error to the dialog. The host
then stops the backend the same way quitting does, replaces the app and
relaunches it. The tray's "Check for updates…" runs the same host check, then
reloads the current page with `?update` when an update exists, which opens the
dashboard dialog, and otherwise shows a native message. An app still running
from Gatekeeper's translocated copy is asked to move to Applications first.

`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` make
`desktop:build` emit the signed `RaceIQ.app.tar.gz` update archive; without them
no archive is built. The release workflow publishes it with `latest.json`
(`packages/tooling/desktop/updater-manifest.ts`). Extra `desktop:build` arguments are
passed to `tauri build`, for example `-- --config updater-test.json` to point a
test build at a local endpoint.

## Race Engineer audio

The backend renders all radio audio: callouts, radio static, beeps and test lines.
The Rust host plays that PCM stream on the default output device
(`src/radio.rs`), so radio keeps playing whichever page is open and with the
main window closed to the tray. No window or webview is involved.

The host connects over loopback when the backend is ready, reconnects by itself,
and follows changes to the default output device. After 30 seconds without audio
it pauses the output, so an idle app does not keep the PC awake. Connection and
device errors are written to stderr with the prefix `RaceIQ radio:`. The message
format is in the [audio stream contract](../../docs/plans/radio-audio-stream-contract.md).

On Linux, audio goes through ALSA. The AppImage does not bundle it, so the system
needs `libasound.so.2` (`libasound2` on Debian and Ubuntu, `libasound2t64` from
Ubuntu 24.04, `alsa-lib` on Fedora and Arch). With PipeWire or PulseAudio, the
ALSA `default` device must route to the sound server (`pipewire-alsa` or
`libasound2-plugins`).

## Runtime contract

Rust starts only the bundled backend with `RACEIQ_DESKTOP=1`, an absolute
`DATA_DIR` and a concrete HTTP port. By default the host asks the OS for an unused port. A nonzero `SERVER_PORT` overrides that default and must be available. Saved dashboard listener settings remain
active for other devices, with loopback added for the native window. A standalone JSON
stdout record `{type:"raceiq-ready",protocolVersion:1,url,udpPort,udpListening}`
announces readiness after initialization. Rust validates the loopback URL before
navigating the window. Startup failure and unexpected exit produce native error
dialogs. UDP bind failure leaves historical data usable and is reported in
readiness and existing backend diagnostics.

On Windows, start at login writes or removes the `RaceIQ Desktop` value under
`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`; the standalone
server's `RaceIQ` value is never touched.

The tray menu controls whether the app starts at login and whether closing the
window hides RaceIQ or quits it. Quit closes the backend's stdin and sends SIGTERM,
then waits for Bun's recording/worker/database drains. The backend also shuts down
gracefully when stdin closes because the host died. The shell does not hard-kill capture work.
Only one instance is admitted; launching again focuses the existing window.
The application page has no Tauri shell, filesystem or general IPC capabilities.

Windows data: `%APPDATA%\RaceIQ`, shared with the standalone server.

macOS default data: existing `~/RaceIQ` when it contains `app.db`; otherwise the
platform app data directory. For isolated testing, set
`RACEIQ_DESKTOP_DATA_DIR` to an absolute directory before launching. The shell
preserves saved dashboard network listeners and origin rules, and adds local
loopback access for its own window. If an explicit `SERVER_PORT` is occupied, startup reports the port conflict.

## Updates (Windows)

Windows uses the same `latest.json` channel as macOS: its `windows-x86_64` entry
points at `RaceIQ-Setup-v<version>.exe`, the NSIS installer, which Tauri
uses directly as the update artifact. The release workflow signs it with the
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` repository
secrets; the public key is committed in `tauri.conf.json`. Install runs the normal
quit path first (overlays close, the backend drains any recording), then NSIS
replaces the app and relaunches it. Errors are logged and never fatal.

Standalone `raceiq.exe` servers from earlier releases look for `RaceIQ-Setup-v*.exe` in
the latest release and run it with Inno Setup's `/SILENT /NORESTART`. The installer
hook (`src-tauri/windows/installer-hooks.nsh`) treats `/SILENT` as a server update: it
installs the desktop app without questions, removes the server and starts the app. Do
not rename the asset, or those servers stop finding updates.

## Verification

```sh
bun test apps/backend/test/unit/runtime/desktop-host.test.ts apps/backend/test/integration/runtime/desktop-lifecycle.test.ts --timeout 60000
bun run --cwd apps/desktop standings:files # text recognition models; without them their fixture test is skipped
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

The backend tests cover port allocation, port ownership, loopback confinement,
readiness, persisted settings across restart and clean shutdown. Rust tests
cover readiness URL validation and the radio audio player. Neither substitutes for
launching the `.app`,
recording live UDP in it, checking WKWebView, or testing shutdown during capture.
