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
tools. It runs `bun run build` (the standalone server build) and then
`tauri build --bundles nsis`. Output: a per-user NSIS installer under
`apps/desktop/src-tauri/target/release/bundle/nsis/`, installing
`raceiq-desktop.exe` with the compiled `raceiq.exe` server under `backend/`.

macOS output: `apps/desktop/src-tauri/target/release/bundle/macos/RaceIQ.app`.
The app bundles `dist/` as its backend resources, including native addons,
workers, catalogs and client assets. The local artifact is ad-hoc signed; it is
not Developer ID-signed or notarized for public distribution.

After a backend build, `bun run --cwd apps/desktop native:dev` runs the native
debug host. Backend sources are compiled by `bun run build:browser`; the host
does not depend on an externally installed Bun at runtime.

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
window hides RaceIQ or quits it. Quit requests SIGTERM and waits for Bun's
recording/worker/database drains. The shell does not hard-kill capture work.
Only one instance is admitted; launching again focuses the existing window.
The application page has no Tauri shell, filesystem or general IPC capabilities.

Windows data: `%APPDATA%\RaceIQ`, shared with the standalone server.

macOS default data: existing `~/RaceIQ` when it contains `app.db`; otherwise the
platform app data directory. For isolated testing, set
`RACEIQ_DESKTOP_DATA_DIR` to an absolute directory before launching. The shell
preserves saved dashboard network listeners and origin rules, and adds local
loopback access for its own window. If an explicit `SERVER_PORT` is occupied, startup reports the port conflict.

## Updates (Windows)

The desktop app updates itself on its own channel, separate from the standalone
`raceiq.exe` installer (whose updater is off when `RACEIQ_DESKTOP=1`). It checks
`https://github.com/SpeedHQ/RaceIQ/releases/latest/download/latest-desktop.json`
once the backend is ready and from the tray item **Check for updates**. If a newer
version exists it asks before installing. Install runs the normal quit path first
(overlays close, the backend drains any recording), then the NSIS installer replaces
the app and relaunches it. Errors are logged and never fatal.

The release workflow signs the installer and publishes `latest-desktop.json` next to
`raceiq-desktop-windows-x64-setup.exe`. The server updater only matches
`RaceIQ-Setup-v*.exe`, so the two channels never see each other's assets.

The public key is not committed. `.github/workflows/release.yml` fetches signing keys
from Infisical (env `prod`) with OIDC and passes `createUpdaterArtifacts` plus
`plugins.updater.pubkey` to the build through `TAURI_CONFIG`. Builds without that
config (local, forks) work, but skip the updater plugin: no tray item, one log line.

Repository variables (Settings, Secrets and variables, Actions, Variables):

| Variable | Purpose |
|---|---|
| `INFISICAL_IDENTITY_ID` | Machine identity (OIDC) the workflow logs in as. Unset skips signing. |
| `INFISICAL_PROJECT_ID` | Infisical project holding the keys. |
| `INFISICAL_SECRET_PATH` | Optional folder, default `/`. Use a dedicated one: every secret there is exported to the job. |

Secrets in Infisical (`prod`): `TAURI_SIGNING_PRIVATE_KEY`,
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `TAURI_SIGNING_PUBLIC_KEY`. The identity's OIDC
subject must allow this repository's release workflow.

## Verification

```sh
bun test apps/backend/test/runtime/desktop-host.test.ts apps/backend/test/runtime/desktop-lifecycle.test.ts --timeout 60000
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml
```

The backend tests cover port allocation, port ownership, loopback confinement,
readiness, persisted settings across restart and clean shutdown. Rust tests
cover readiness URL validation. Neither substitutes for launching the `.app`,
recording live UDP in it, checking WKWebView, or testing shutdown during capture.
