# Desktop app on Windows and Linux with signed updates

Status: proposed, awaiting approval.

Today only macOS ships the Tauri desktop app (`apps/desktop`). Windows ships an Inno Setup installer around the compiled Bun server (`installer/raceiq.iss`), and Linux ships a hand-built AppImage (`packages/tooling-build/src/build/build-appimage.ts`). Tauri updater artifacts and `latest.json` therefore exist for `darwin-aarch64` only. This plan ships the same Tauri host on Windows x64 (NSIS installer) and Linux x64 (AppImage), and publishes one `latest.json` that covers all three platforms.

## Scope

In scope:
- Tauri host builds for `x86_64-pc-windows-msvc` and `x86_64-unknown-linux-gnu`.
- Windows NSIS installer and Linux AppImage replace the Inno and appimagetool release assets.
- Updater artifacts (`.exe.sig`, `.AppImage.sig`) and a combined `latest.json` in the GitHub Release.
- One-time migration for existing Inno installs and existing AppImage users.

Out of scope:
- Authenticode signing. There is no Windows certificate today, so SmartScreen warnings stay as they are now.
- arm64 builds for Windows or Linux; deb, rpm, or MSI packages.
- A custom Windows or Linux titlebar. Those platforms use native decorations; the macOS `titlebar.rs` stays macOS-only.
- Browser-only compiled server users (`bun run build`, Docker). They keep the current update path.

## Acceptance criteria

| ID | Criterion |
|---|---|
| A1 | `bun run desktop:build` produces a working installer on macOS, Windows x64, and Linux x64. |
| A2 | On a fresh Windows install, the NSIS installer installs per-user without admin rights, launches RaceIQ, and the dashboard loads from the bundled backend without a console window. |
| A3 | On Linux, the AppImage launches RaceIQ under X11/Wayland and the dashboard loads from the bundled backend. |
| A4 | The release contains `RaceIQ-Setup-v<ver>.exe`, `RaceIQ-v<ver>-linux-x86_64.AppImage`, `.zsync`, the macOS assets, and one `latest.json` with `darwin-aarch64`, `windows-x86_64`, and `linux-x86_64` entries whose signatures verify against `plugins.updater.pubkey`. |
| A5 | An installed vN updates in-app to vN+1 on each platform through the dashboard's existing update dialog, restarts, and reports vN+1. |
| A6 | Upgrading over an existing Inno install keeps `%APPDATA%\RaceIQ` (database, settings, recordings) and the stored AI key. It removes the Inno uninstall entry, shortcuts, and leftover program files, and leaves exactly one RaceIQ in Apps & Features. |
| A7 | Existing AppImage users keep `$HOME/RaceIQ` data, and AppImageUpdate still finds the new AppImage through the `.zsync` file. |
| A8 | Quitting from the window or tray stops the backend gracefully on Windows (captures flushed, no orphaned `raceiq.exe`). |
| A9 | The macOS signing, notarization, and update flow behaves as before. |

## Design and tasks

### Rust host (`apps/desktop/src-tauri`)
1. `backend.rs`
   - Spawn `raceiq.exe` on Windows and `raceiq` elsewhere.
   - Set `CREATE_NO_WINDOW` on Windows.
   - Move `libc` to a `cfg(unix)` dependency in `Cargo.toml`.
2. `backend.rs::stop`
   - Unix keeps `SIGTERM`.
   - Windows has no SIGTERM. `stop()` already drops the backend's stdin; with `RACEIQ_DESKTOP=1` the backend treats stdin EOF as SIGTERM and runs the same `gracefulShutdown`.
   - On Windows the host waits up to 30 s for exit, then hard-kills.
3. `backend.rs` data directory: today's legacy check is `home/RaceIQ`, which misses Windows data at `%APPDATA%\RaceIQ` (`server/runtime/config/paths.ts:47`). Use these legacy paths:
   - Windows: `data_dir()/RaceIQ` (`%APPDATA%\RaceIQ`).
   - Linux and macOS: `home/RaceIQ`. This already matches the AppImage `AppRun` default.
4. `updater.rs`: gate the `AppTranslocation` check to macOS. Windows and Linux installs through the updater plugin as they are.

### Bundle config and build
5. `tauri.conf.json`
   - Add a `.ico` icon.
   - Windows: `bundle.windows.nsis.installMode = "currentUser"`, `webviewInstallMode = downloadBootstrapper`, and `installerHooks` (task 7).
   - Keep `resources` → `backend/`.
6. `scripts/desktop/build.ts`
   - Drop the darwin-only throw.
   - Pick bundles per platform: `app` on macOS, `nsis` on Windows, `appimage` on Linux.
   - Run keychain import and Mach-O signing only on macOS.
   - Updater artifacts stay gated on `TAURI_SIGNING_PRIVATE_KEY`.
   - Copy and rename the outputs to the release asset names above.

### Migration bridges
7. Windows NSIS `NSIS_HOOK_PREINSTALL`
   - Kill `raceiq.exe` and the process listening on port 3117.
   - If `HKCU\...\Uninstall\{d023ef37-98d7-40de-94b3-58cea61b4d95}_is1` exists, delete that key, the Inno shortcuts, `raceiq-launcher.vbs`, `unins000.*`, and old program files in `%LOCALAPPDATA%\RaceIQ`.
   - Never run the Inno uninstaller: its `UninstallRun` deletes the stored AI key (`cmdkey /delete:RaceIQ:gemini-api-key`).
8. Inno-era clients still download `RaceIQ-Setup-v*.exe` and run it with `/SILENT /NORESTART` (`check.ts`). NSIS ignores those flags, so this one-time migration shows the normal installer UI. The asset name stays the same so those clients still find it. Release notes tell Windows users to expect this.
9. Linux: generate `.zsync` from the Tauri AppImage with `zsyncmake`, keeping the asset name, so AppImageUpdate users migrate once. After that, the Tauri updater handles updates.

### Backend and server
10. `server/runtime/update/check.ts`: when `DESKTOP_HOST` is set, always route through the desktop channel, including on Windows and Linux. Skip the Inno download path, and don't start the server's own tray (`server/runtime/platform/tray.ts`); Tauri owns the tray.

### Release workflow (`.github/workflows/release.yml`)
11. `build-windows` and `build-linux`
   - Add a Rust toolchain. Linux also needs `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, and `librsvg2-dev`.
   - Run `bun run desktop:build` with the Tauri signing secrets.
   - Keep the DB-upgrade test, the server smoke test, and the `raceiq-dist-windows` artifact that later E2E jobs use.
   - Upload the installer and its `.sig`.
   - Remove the Inno and appimagetool steps.
12. Move `latest.json` generation from `build-macos` to the release job.
   - `updater-manifest.ts` takes the downloaded artifact directories and writes all three platform entries.
   - It fails if any signature is missing.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Inno install sits in `%LOCALAPPDATA%\RaceIQ`, which is also NSIS's per-user default | Preinstall hook removes Inno files before extraction | A6 |
| Inno uninstaller deletes the AI key | Never invoke it; remove its registry key and files directly | A6 |
| Old backend still running during install | Hook kills `raceiq.exe` and the port-3117 owner | A6 |
| WebView2 missing (older Windows 10) | NSIS download bootstrapper installs it; offline installs fail with the bootstrapper's error | A2 |
| Windows has no SIGTERM | Host closes backend stdin; backend treats EOF as SIGTERM, then the 30 s wait and hard-kill | A8 |
| Data at `%APPDATA%\RaceIQ` vs Tauri's `app_data_dir` | Windows-specific legacy path | A6 |
| AppImage on a distro without FUSE | Same as today's AppImage; `--appimage-extract-and-run` documented | A3 |
| One platform's build fails | Manifest step fails the release, so no partial `latest.json` | A4 |
| Updater offered a version other than the dashboard's | Existing host check refuses it (unchanged) | A5 |

## E2E validation

Each scenario runs in CI on the real installer and host binary, with no mocks of the host or backend.

| Scenario | Setup → action → expected | Criteria |
|---|---|---|
| E1 Windows fresh install | `windows-latest`: run `RaceIQ-Setup.exe /S` with a temp `RACEIQ_DESKTOP_DATA_DIR`, launch the host → backend logs ready, `GET /api/health` on the reserved port returns 200, and no console window process exists | A1, A2 |
| E2 Linux fresh launch | `ubuntu-22.04` under `xvfb-run`: launch the AppImage → same readiness checks | A1, A3 |
| E3 Updater round trip | Per platform: build vN and vN+1 with `--config updater-test.json` pointing at a local `latest.json` server; install vN, trigger the dashboard update endpoint → host restarts and reports vN+1 | A4, A5 |
| E4 Inno → NSIS migration | Windows: install the last published Inno `RaceIQ-Setup.exe /VERYSILENT`, seed `app.db` and a `cmdkey` AI key, then run the new NSIS installer → data and key intact, `_is1` key gone, one uninstall entry, app launches against the old data | A6 |
| E5 Graceful quit | Windows and Linux: start a recording, quit from the tray → capture file finalized, no `raceiq(.exe)` process left | A8 |
| E6 Manifest integrity | Release job: verify each `latest.json` signature against the pubkey with the minisign verifier | A4 |
| E7 AppImage zsync | `zsync` against the published `.zsync`, starting from the previous AppImage → produces a byte-identical new AppImage; data in `$HOME/RaceIQ` is reused on launch | A7 |
| E8 macOS regression | Existing `build-macos` verification (codesign, stapler, spctl) plus E3 on macOS | A9 |

## Risks
- The interactive one-time Windows migration (task 8) can't be made silent, because Inno-era clients pass Inno-only flags.
- Unsigned NSIS installers trigger SmartScreen, as the Inno installer does today.
- Bundling WebKitGTK makes the Linux AppImage much larger than today's.
- CI time grows because of the Rust builds on two more runners.
