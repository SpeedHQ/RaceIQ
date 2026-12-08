# RaceIQ desktop host

This workspace owns the native Tauri window and its supervised compiled Bun
backend. It does not run telemetry or database logic in Rust. See the
[architecture overview](../../docs/architecture/overview.md) for service boundaries.

## Build

Use the root manifest's pinned Bun version, Rust and Xcode on Apple Silicon:

```sh
bun install --frozen-lockfile
bun run desktop:build
```

Output: `apps/desktop/src-tauri/target/release/bundle/macos/RaceIQ.app`.
The app bundles `dist/` as its backend resources, including native addons,
workers, catalogs and client assets. Without `APPLE_SIGNING_IDENTITY` the app is
ad-hoc signed. With it, the build signs every backend Mach-O file with Hardened
Runtime (the Bun server also gets `src-tauri/entitlements/backend.plist`) before
Tauri signs the app; `APPLE_ID`, `APPLE_PASSWORD` and `APPLE_TEAM_ID` also
notarize and staple it. `APPLE_CERTIFICATE` (base64 `.p12`) and
`APPLE_CERTIFICATE_PASSWORD` import the certificate into a temporary keychain
for CI. The release workflow publishes the notarized app as
`RaceIQ-v<version>-macos-arm64.zip`.

### Windows and Linux

`bun run desktop:build` builds an NSIS installer on Windows x64
(`bundle/nsis/RaceIQ_<version>_x64-setup.exe`, needs Rust and the MSVC toolchain)
and an AppImage on Linux x64 (`bundle/appimage/RaceIQ_<version>_amd64.AppImage`;
needs Rust plus `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev
patchelf`). Set `TAURI_SIGNING_PRIVATE_KEY` (and its password) to also emit the
updater `.sig` files. `bun scripts/desktop/collect-artifacts.ts <version>` copies
the current platform's outputs to the release names (`RaceIQ-Setup-v<version>.exe`,
`RaceIQ-v<version>-linux-x86_64.AppImage` plus `.zsync` via `zsyncmake`,
`RaceIQ-v<version>-macos-arm64.zip`) and `bun scripts/desktop/updater-manifest.ts
<version> <download-base-url> <artifacts-dir>` writes one `latest.json` covering
`darwin-aarch64`, `windows-x86_64` and `linux-x86_64`; it fails if any platform's
asset or signature is missing. Windows installers are not Authenticode-signed, so
SmartScreen warns as before.

Migration notes:

- Inno-era Windows clients download `RaceIQ-Setup-v*.exe` and pass Inno-only flags,
  so the first upgrade to the NSIS installer shows the installer window once. The
  installer removes the Inno uninstall entry and files without running the Inno
  uninstaller, so `%APPDATA%\RaceIQ` data and the stored AI key survive.
- Existing AppImage users keep `$HOME/RaceIQ` data; AppImageUpdate finds the new
  AppImage through the `.zsync` file, and later updates use the in-app updater.
- Without FUSE, run the AppImage with `--appimage-extract-and-run`.

CI checks these on the real artifacts (`scripts/ci/desktop-smoke.ts`: fresh
launch and graceful quit, Inno to NSIS migration, zsync; and
`scripts/ci/desktop-update-smoke.ts`: in-app update from a lower-version build
against a local update server). The update smoke does not cover macOS, which would
need a notarized old build.

After a backend build, `bun run --cwd apps/desktop native:dev` runs the native
debug host. Backend sources are compiled by `bun run build`; the host
does not depend on an externally installed Bun at runtime.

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
four hours, and reports each result to the backend, which shows the update badge
in the app bar. In desktop mode the backend never polls GitHub. The badge opens
the desktop update dialog (`DesktopUpdateDialog`), separate from the server's
update dialog: it shows the `latest.json` notes, then download, install and
restart steps. Its Install button calls `POST /api/update/apply`, and Settings'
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
(`scripts/desktop/updater-manifest.ts`). Extra `desktop:build` arguments are
passed to `tauri build`, for example `-- --config updater-test.json` to point a
test build at a local endpoint.

## Runtime contract

Rust starts only the bundled backend with `RACEIQ_DESKTOP=1`, an absolute
`DATA_DIR` and a concrete HTTP port. By default the host asks the OS for an unused port. A nonzero `SERVER_PORT` overrides that default and must be available. Saved dashboard listener settings remain
active for other devices, with loopback added for the native window. A standalone JSON
stdout record `{type:"raceiq-ready",protocolVersion:1,url,udpPort,udpListening}`
announces readiness after initialization. Rust validates the loopback URL before
navigating the window. Startup failure and unexpected exit produce native error
dialogs. UDP bind failure leaves historical data usable and is reported in
readiness and existing backend diagnostics.

The tray menu controls whether the app starts at login and whether closing the
window hides RaceIQ or quits it. Quit requests SIGTERM and waits for Bun's
recording/worker/database drains. The shell does not hard-kill capture work.
Only one instance is admitted; launching again focuses the existing window.
The application page has no Tauri shell, filesystem or general IPC capabilities.

Default data: existing `~/RaceIQ` when it contains `app.db`; otherwise the
platform app data directory. For isolated testing, set
`RACEIQ_DESKTOP_DATA_DIR` to an absolute directory before launching. The shell
preserves saved dashboard network listeners and origin rules, and adds local
loopback access for its own window. If an explicit `SERVER_PORT` is occupied, startup reports the port conflict.

## Verification

```sh
bun test apps/backend/test/runtime/desktop-host.test.ts apps/backend/test/runtime/desktop-lifecycle.test.ts --timeout 60000
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

The backend tests cover port allocation, port ownership, loopback confinement,
readiness, persisted settings across restart and clean shutdown. Rust tests
cover readiness URL validation. Neither substitutes for launching the `.app`,
recording live UDP in it, checking WKWebView, or testing shutdown during capture.
