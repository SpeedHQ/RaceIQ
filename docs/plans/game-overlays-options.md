# Game instrument overlays: Tauri or Bun

Status: decided. Phase 1 is Bun browser sources. Phase 2 overlays are windows of the existing Tauri desktop app, shipped on Windows as a new, separate download; `raceiq.exe` stays a standalone server release. No implementation has started.

Related: [Contract](game-overlays-contract.md), [Backend and host plan](game-overlays-backend-plan.md), [UI plan](game-overlays-ui-plan.md).

## Goal

Give drivers and streamers the instrument overlays they expect from tools such as RaceLab, SimHub and iOverlay: relative, standings, fuel, delta, inputs, tyres, track map, flags and session info, shown on the stream and, optionally, on top of the game itself.

## What exists today

- A Bun-served overlay page, `/overlay?widget=<id>&unit=<metric|imperial>` (`apps/client/src/routes/overlay.tsx`), with seven widgets: `driving`, `inputs`, `timing`, `standings`, `nearby`, `damage`, `distance` (`apps/client/src/lib/streaming-config.ts`).
- A **Portable → Streaming** tab that previews widgets and copies URLs for OBS browser sources ([user guide](../../user-docs/guides/streaming-overlays.md)).
- Widget data is projected in the client from the live telemetry schema, frame and view (`apps/client/src/lib/streaming-data.ts`); nothing is computed per widget on the server.
- A Tauri 2 host in `apps/desktop/` that supervises the compiled Bun backend. It bundles for macOS only. Windows ships `raceiq.exe` with a tray icon and an installer, and opens the dashboard in the user's browser.

So the stream path already works through Bun. Two things are missing:

1. **Widget coverage.** No relative for most games, no fuel, tyres, delta bar, track map, flags, sectors or session info.
2. **An on-screen shell.** Nothing can draw a transparent, always-on-top, click-through window over the game. A browser source only exists inside OBS; a single-monitor driver cannot see it.

"Tauri or Bun" is therefore a question about the second gap only. The widgets stay web components served by Bun in every option.

## Options

### A. Bun only: browser sources

Keep serving `/overlay` from the Bun server and add widgets.

- Reaches every streamer using OBS, Streamlabs, or a second streaming PC over the LAN.
- No new binary, no installer change, no new runtime dependency.
- Cannot put anything over the game. Drivers without a second monitor get nothing.

### B. Bun owns native overlay windows

The Bun process (or a Bun child process) creates the windows through a webview binding or direct `bun:ffi` calls into Win32.

- One language and one toolchain.
- Bun has no desktop windowing API of its own. A third-party binding would be a new dependency whose support for transparent, click-through, topmost, per-monitor-DPI windows is unverified. `[INFERENCE]` The missing pieces would be hand-written Win32 FFI (`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST`, monitor enumeration, global hotkeys), which is exactly the surface Tauri already maintains.
- Native modules must be shipped beside the single compiled `raceiq.exe`, which complicates the single-binary distribution the migration system was designed around.
- A webview crash in the recording process would endanger capture, so it would need a child process anyway. At that point it is a second executable with a worse toolkit.

### C. Tauri owns native overlay windows

A Tauri 2 process creates one webview window per widget and points each at the existing `/overlay` URL.

- Tauri 2 exposes the needed window properties directly: transparent, undecorated, always-on-top, skip-taskbar, ignore-cursor-events, per-monitor positioning, plus a global-shortcut plugin.
- The repository already has Tauri 2, Rust build steps, and a stdout/stdin supervision protocol between Rust and the Bun backend (`apps/desktop/src-tauri/src/backend.rs`).
- Adds a Rust build to the Windows release, a second executable to the installer, and a dependency on the WebView2 runtime. `[INFERENCE]` WebView2 is preinstalled on Windows 11 and present on most Windows 10 machines; absence must be handled, not assumed away.

Two shapes:

- **C1. Move Windows onto the full Tauri host.** The Tauri app owns the main window, tray, updater and overlays. Largest change; replaces the Windows tray, installer and update path at once.
- **C2. Overlay helper.** A small Tauri executable, `raceiq-overlay.exe`, that owns only overlay windows. The existing Bun backend launches and supervises it. Windows packaging, tray and updater stay as they are.

## Comparison

| Criterion | A. Bun browser sources | B. Bun native windows | C1. Full Tauri host on Windows | C2. Tauri overlay helper |
| --- | --- | --- | --- | --- |
| Overlays in OBS | Yes (exists) | Yes | Yes | Yes |
| Overlays over the game | No | Yes, if FFI work succeeds | Yes | Yes |
| Second streaming PC | Yes | Yes | Yes | Yes |
| New native code to own | None | High, unproven | High | Low |
| Change to Windows packaging | None | Native modules beside the binary | Replaces tray, installer, updater | One extra executable |
| Risk to telemetry recording | None | Medium | Medium (new supervisor) | Low (separate process) |
| Reuses existing repo code | Overlay page | Overlay page | Overlay page, `apps/desktop` | Overlay page, `apps/desktop` patterns |
| Time to first user value | Shortest | Longest | Long | Short after phase 1 |

## Decision

Do **A, then overlays in the existing Tauri host**. They are two phases over one widget implementation.

- **Phase 1 (Bun, no native work):** expand the widget catalogue and add saved layouts. Every widget ships as a browser source first. This is independent of the shell.
- **Phase 2 (existing Tauri host):** the desktop app in `apps/desktop/` opens the same widgets as transparent windows over the game, with an edit mode for dragging and resizing. Gated behind a release feature flag until verified against real sims.

Why the existing host instead of a C2 helper:

- No second executable, no second supervisor and no Bun-spawns-Rust process. The host already owns the process tree, a validated loopback origin and a stdio channel to the backend; overlay commands extend that channel.
- Overlay windows share the host's webview runtime. If the main window loads, overlay windows can too, so a separate "WebView2 missing" failure path disappears.
- A failing overlay window cannot touch capture: capture runs in the Bun child process, not in the host.

Reject **B**: it rebuilds Tauri's windowing layer through FFI for no user-visible gain.

### Risk this choice takes on

The existing host is not a Windows product today. `packages/tooling/desktop/build.ts` refuses non-macOS builds, `tauri.conf.json` bundles only a macOS `.app`, start-at-login is implemented only for macOS, CI builds the host only on macOS, and in-app updates are disabled whenever the backend runs under the host (`RACEIQ_DESKTOP=1` in `packages/backend-core/runtime/update/check.ts`). Every supported sim runs on Windows, so phase 2 has no users until the host ships on Windows. That Windows work is now a prerequisite inside phase 2, not optional.

## Limits that no option removes

- **Exclusive fullscreen.** An ordinary topmost window is not drawn over a game in exclusive fullscreen. Drivers must use borderless or windowed mode. Drawing inside the game's swap chain would require injection, which RaceIQ will not do because of anti-cheat risk.
- **OBS game capture.** Game capture records the game's frames only, so overlay windows do not appear on stream. Streamers keep using browser sources for the stream; overlay windows are for the driver. Display capture shows both.
- **VR.** Desktop windows are not visible in a headset. Out of scope.
- **Data availability.** A widget can only show what the game sends. Channels a game does not provide stay `unavailable`, per the [telemetry semantic rules](../reference/semantics.md); no widget approximates one channel from another.

## Packaging decision

Windows gets two separate releases, matching macOS:

- **`raceiq.exe` (unchanged).** The standalone server with its tray, installer, start-at-login and in-app updates. It keeps serving the dashboard and browser-source overlays.
- **RaceIQ desktop (new).** The Tauri app from `apps/desktop/`, built as `raceiq-desktop.exe`. It is a wrapper around the same `raceiq.exe` server build: it bundles it, launches it as a child process and connects its window to it over loopback, exactly as the macOS `.app` does. It is the only release that can show overlays over the game.

Consequences, handled in the [backend plan](game-overlays-backend-plan.md#edge-cases):

- Both releases use the standalone server's default data directory, `%APPDATA%\RaceIQ`, so they share one library. A new data-directory lock stops two servers opening it at once.
- If the standalone server is already running, the desktop app reports it and exits instead of starting a second server.
- Both write a Windows start-at-login entry; they use different names.
- The desktop installer offers to replace an installed standalone server: it shuts the server down cleanly, uninstalls it, keeps the library and moves the start-at-login choice over. Declining keeps both.

Overlays stay Windows-only. macOS has the host but no sim that draws on the same Mac.
