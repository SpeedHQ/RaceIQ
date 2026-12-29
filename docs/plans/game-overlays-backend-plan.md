# Game instrument overlays: backend and host plan

Status: ready; [contract](game-overlays-contract.md) agreed. The desktop app ships on Windows as a new download; `raceiq.exe` stays a standalone release ([packaging decision](game-overlays-options.md#packaging-decision)). Counterpart: [UI plan](game-overlays-ui-plan.md).

## Scope

Owned here:

- Live schema semantics the new widgets need (contract section 1).
- Layout storage and routes (contract section 2).
- Overlay host status, routes, broadcasts and the backend side of the host channel (contract section 3).
- The overlay window (one `overlay-canvas` window) in the existing Tauri desktop app (`apps/desktop/`).
- Shipping that desktop app on Windows as a new release: a wrapper that launches the bundled `raceiq.exe` server and connects its window to it. `raceiq.exe` itself and its standalone installer, tray and updater are not changed.

Not owned here: widget rendering, the Streaming tab, translations, user docs.

## Owned files and components

| Area | Location |
| --- | --- |
| Per-game semantic audit and additions | `packages/shared/telemetry/`, per-game `packages/game-<id>/`, `packages/backend-core/telemetry/`, `packages/backend-core/live-strategy/` |
| Layout schema and validation | `packages/shared/` (new `overlays` contract module, imported by client and server) |
| Layout and host routes | new route group composed in `apps/backend/src/routes/index.ts` |
| Layout persistence | the settings store behind `@raceiq/settings/server` |
| WebSocket notifications | `packages/backend-core/runtime/websocket-manager.ts` (`broadcastNotification`) |
| Release feature flag `gameOverlays` | `packages/shared/platform/runtime/release-feature-flags.ts` |
| Host channel, backend side | `apps/backend/src/runtime/desktop-host.ts` (stdout records), `apps/backend/src/runtime/shutdown.ts` (stdin reader) |
| Overlay window | new `overlay` module in `apps/desktop/src-tauri/src/`, wired from `main.rs` and `backend.rs` |
| Windows desktop build and release | `packages/tooling/desktop/build.ts`, `apps/desktop/src-tauri/tauri.conf.json`, `.github/workflows/build-test.yml`, `.github/workflows/release.yml` |

## Tasks

Phase 1 (Bun only):

- **B1. Semantic audit.** For each new widget, list the semantics it needs and, per game, whether the live schema already carries them. Write the result into the contract's widget table. Output decides which of B2's additions are real work.
- **B2. Add missing semantics.** Add only native channels a game actually reports, one-to-one, or values the server already computes authoritatively (delta to best, sector state, fuel estimates from `live-strategy`). A game that lacks a channel stays `unavailable`.
- **B3. Layout contract module.** `OverlayLayoutV1`, widget id list and a validator in `packages/shared`. The existing client list in `apps/client/src/lib/streaming-config.ts` moves to this module so there is one source of widget ids.
- **B4. Layout routes.** `GET`/`PUT /api/overlays/layout`, persistence in `settings.json`, `overlay-layout-updated` broadcast.

Phase 2a (desktop app as a new Windows release):

- **W1. Windows build.** Remove the macOS-only guard in `packages/tooling/desktop/build.ts`; add a Windows bundle target to `tauri.conf.json` whose backend resource is the same compiled `raceiq.exe` server build the standalone release ships. The host launches it with `RACEIQ_DESKTOP=1` and connects its window to the URL in `raceiq-ready`, as on macOS. On Windows the host passes `%APPDATA%\RaceIQ`, the standalone server's default data directory, so both releases share one library. Build and `cargo test` the host on Windows in CI. The backend's Windows stdin shutdown path in `backend.rs` is exercised here for the first time in a shipped build.
- **W2. Start at login on Windows.** Implement the tray's start-at-login items for Windows; today they compile to no-ops off macOS. Use its own `Run` value name, not `RaceIQ`, which `raceiq.exe` owns (`packages/runtime-config/platform/launch-on-login.ts`).
- **W3. Updates.** The backend disables in-app updates under `RACEIQ_DESKTOP=1`. Give the Windows desktop app its own update path, fed by its own release asset; `raceiq.exe`'s updater must never pick the desktop asset, and the reverse.
- **W4. Release.** Publish `raceiq-desktop` as an additional Windows asset from `release.yml`, beside the unchanged `raceiq.exe` zip and installer. Its installer uses its own install directory, shortcuts and uninstall entry. Add the desktop download to user docs and the release-asset list; update every command and script reference in the same change.
- **W5. Data-directory lock.** The backend takes an exclusive lock in its data directory before opening the database or binding UDP, and exits with a distinct "already in use" startup error when it cannot. Applies to every launch path, standalone or wrapped, on every platform.
- **W6. Optional replacement of the standalone install.** When the desktop installer finds an installed `raceiq.exe`, it offers a pre-checked "Replace the standalone RaceIQ server" option. Kept checked, the installer requests the server's existing graceful shutdown and waits for it, uninstalls it, keeps the shared library, and carries the start-at-login choice over to the desktop app's own `Run` entry. Unchecked, both stay installed and W5 keeps them apart. Never removes user data.

Phase 2b (overlays in the host):

- **B5. Feature flag.** `gameOverlays` / `RACEIQ_FEATURE_GAME_OVERLAYS`, default off.
- **B6. Host channel.** Host launches the backend with `RACEIQ_DESKTOP_OVERLAYS=1` on Windows and pipes stdin on every platform it advertises overlays on. Backend emits `raceiq-overlay` stdout records; the stdin reader in `shutdown.ts` dispatches `overlay-*` lines and keeps the shutdown command unchanged.
- **B7. Overlay window.** Rust `overlay` module: parse `raceiq-overlay` records in the existing stdout reader thread; reconcile the single borderless, transparent, always-on-top, skip-taskbar `overlay-canvas` window spanning the union of all monitors, loading `/overlay-canvas?monitors=<JSON>` (physical px relative to the window); click-through unless editing, mouse captured and focused while editing; show it while editing or while an enabled placement exists and a registered game is in front; send `overlay-editing false` on Alt+F4 while editing; register the hotkey with `tauri-plugin-global-shortcut`. The window URL comes only from the host's validated `raceiq-ready` origin. The window gets no capabilities.
- **B8. Host routes and broadcast.** Contract section 3, including remembered running state and `starting` → `running` on `overlay-applied`.
- **B9. Shutdown order.** Host closes the overlay window, then runs its existing `backend::stop` drain.

B1 blocks UI widget work per widget. B3 blocks UI layout work and should land first; it is small. W1–W6 block shipping phase 2 but not building it: B5–B9 can be developed and tested on a local Windows host build. Phase 2 work is independent of phase 1 UI work.

## Acceptance criteria

- BA1: `GET /api/overlays/layout` on a fresh data directory returns the empty default layout.
- BA2: a valid `PUT` is persisted, returned, survives restart, and broadcasts exactly one `overlay-layout-updated`.
- BA3: each invalid case in the contract (duplicate id, unknown widget, out-of-range bound, more than 24 placements, wrong `version`) returns `400 invalid-layout` and stores nothing.
- BA4: every semantic added in B2 appears in the live schema only for games that report it; no existing semantic changes meaning.
- BA5: with the feature off, off Windows, or without `RACEIQ_DESKTOP_OVERLAYS=1`, host status is `unsupported` with the matching `reason`, and `start` returns `409`.
- BA6: `start` emits one `apply` with `running: true` and reaches `running` after `overlay-applied`; a second `start` emits no duplicate windows.
- BA7: a layout saved from the canvas page with `PUT /api/overlays/layout` is persisted and broadcasts `overlay-layout-updated`; `overlay-editing false` from the host (Alt+F4 or hotkey) sets `editing` to `false`.
- BA8: an `overlay-error` yields `failed`/`window-error`, with capture and WebSocket broadcast unaffected.
- BA9: quitting the desktop app closes the overlay window before the backend drain starts; the drain completes as before.
- BA10: the Windows desktop app builds in CI, installs, starts at login when enabled, updates, and uninstalls cleanly (W1–W4).
- BA11: installing, running, updating or uninstalling either Windows release leaves the other's files, data, login entry and update channel unchanged.
- BA12: with replacement chosen, the standalone install is gone, laps and settings are intact, the start-at-login choice is unchanged and held only by the desktop app, and no lap in progress is lost. With replacement declined, nothing of the standalone install changes (W6).

## Edge cases

| # | Case | Expected behaviour | Handling | Affects |
| --- | --- | --- | --- | --- |
| BE1 | `settings.json` holds a layout with a widget id this build does not know (downgrade) | Layout loads; unknown placements are dropped on read, not rewritten until the next save | Validator filters on read, strict on write | BA1, BA2 |
| BE2 | Two clients `PUT` concurrently | Last write wins; both receive the broadcast and converge | Single in-process write path | BA2 |
| BE3 | Host never answers an `apply` | `failed`/`window-error` after a fixed timeout | Backend timer per `apply` | BA6, BA8 |
| BE4 | Backend stdout carries log lines between overlay records | Host ignores non-record lines, as it does for `raceiq-ready` | Parse only standalone JSON lines with a known `type` | BA6 |
| BE5 | Saved monitor id no longer connected, or bounds off-screen | Widget drawn on the primary monitor, clamped inside it; stored bounds are not rewritten until the user saves a move | Clamp in the canvas page's placement-to-rect conversion | BA6 |
| BE6 | Mixed-DPI monitors | Widgets land at saved physical pixels on each monitor | Layout stores physical px; the host passes physical monitor rectangles and the page divides by `devicePixelRatio` | BA6, BA7 |
| BE7 | Hotkey already registered elsewhere | Overlays run; hotkey inert; editing via route only | Registration failure is non-fatal and logged | BA6 |
| BE8 | Dashboard password enabled | Overlay canvas loads without a manual sign-in | Same loopback access the host already grants its main window | BA6 |
| BE9 | Backend port changes between runs | Overlay window uses the current origin | Host reads origin from each run's `raceiq-ready`; nothing stored | BA6 |
| BE10 | Backend exits unexpectedly | Host shows its existing failure dialog; overlay window closes | Existing `backend::monitor` path closes overlays first | BA8 |
| BE11 | Drag emits many moves | One stored update per **Save** | The page keeps a draft and saves once | BA7 |
| BE12 | Game switches while overlays run | Windows stay; widgets follow the new live schema | No host action; widget page reacts to schema | BA4 |
| BE13 | Second RaceIQ launch | No second set of windows | Existing single-instance plugin | BA6 |
| BE14 | Dashboard opened from another device while overlays run | Controls act on the RaceIQ PC | Routes are the only control path | BA6 |
| BE15 | Standalone `raceiq.exe` already running when the desktop app starts | Desktop app does not start a second server on the shared library; it shows a clear "RaceIQ server is already running" error and exits. Recording in the standalone server continues | Data-directory lock (BE17) fails at backend startup; host reports it through its existing startup-failure dialog | BA11 |
| BE16 | Both releases have start at login enabled | Both entries exist and are independently removable; whichever starts second hits BE15 | Distinct `Run` value names (W2) | BA11 |
| BE17 | Two backends open the same data directory (both releases, or any custom `DATA_DIR`) | Only the first opens it; the second exits at startup with an "already in use" error before touching the database or UDP | New data-directory lock taken by the backend before opening the database | BA11 |
| BE18 | Standalone server is recording when replacement runs | Installer waits for the graceful shutdown drain; the lap is saved before files are removed | Installer uses the server's existing graceful shutdown, never a hard kill; a drain timeout aborts replacement and leaves the standalone install in place | BA12 |
| BE19 | Standalone start-at-login was off, or disabled in Task Manager (`StartupApproved`) | Desktop app's login entry stays off | W6 reads both `Run` and `StartupApproved` before writing the desktop entry | BA12 |
| BE20 | Standalone server used a custom `DATA_DIR` | Desktop app uses the same directory after replacement | W6 carries the directory into the desktop app's `RACEIQ_DESKTOP_DATA_DIR` setting | BA12 |
| BE21 | Standalone uninstall fails or is cancelled | Desktop app is installed; standalone install stays usable; installer says replacement did not complete | Replacement runs after the desktop install and is not rolled back into it | BA12 |

## Verification

End-to-end scenarios are defined once in the [UI plan](game-overlays-ui-plan.md#end-to-end-scenarios); this plan owns S6–S9 and contributes server behaviour to S1–S5. Mapping:

| Criterion or case | Scenario |
| --- | --- |
| BA1, BA2, BE2 | S3, S4 |
| BA3 | S5 |
| BA4, BE12 | S1, S2 |
| BA5 | S9 |
| BA6, BA7, BE4, BE5, BE6, BE7, BE8, BE9, BE11, BE13, BE14 | S6, S7 |
| BA8, BA9, BE3, BE10 | S8 |
| BA10 | Windows release check, below |
| BA11, BE15, BE16, BE17 | Coexistence check, below |
| BA12, BE18, BE19, BE20, BE21 | Replacement check, below |
| BE1 | S4 |

Coexistence check (BA11): on a clean Windows machine install `raceiq.exe` and the desktop app. Record a lap in one and confirm it appears in the other. Start the standalone server, then the desktop app, and confirm the desktop app shows the "already running" error while recording continues. Enable start at login in both, reboot, and confirm both entries and that only one server runs. Update and uninstall each, and confirm the other and the shared library are untouched.

Replacement check (BA12): on a clean Windows machine install `raceiq.exe` and record a lap. Run the desktop installer with replacement kept, once with start at login on, once with it disabled in Task Manager, and once with a custom `DATA_DIR`; also run it while a lap is recording. Confirm the standalone install is gone, laps are present, the login state matches, and the in-progress lap was saved. Repeat with replacement unchecked and confirm the standalone install is untouched. Force the uninstall to fail and confirm both apps remain usable.

Supplementary, not a substitute for the scenarios:

- Route tests for the layout and host routes, driving the backend's stdin and reading its stdout records the way `apps/backend/test/unit/runtime/desktop-host.test.ts` does today.
- `cargo test` for record parsing, layout reconciliation and origin validation.
- `bun run typecheck`.

Windows release check (BA10): build the desktop app in CI, install on a clean Windows machine, enable start at login and reboot, apply an update, uninstall, confirm files and login entry are gone.

Cannot be automated and must be reported as manual evidence, not as passed tests: visibility over each supported sim in borderless mode, and input reaching the sim while widgets are click-through.

## Hide hotkey (contract section 5)

Implements [contract section 5](game-overlays-contract.md#5-hide-hotkey) on the backend and desktop host.

- Backend owns `overlayHideHotkey` persistence (layout store), `PUT /api/overlays/host/hide-hotkey`, the `hideHotkey`/`hideHotkeyRegistered` status fields, `hideHotkey` in `apply`, and the `overlay-hide-hotkey` host message. Covers HK1, HK2, HK5 in `apps/backend/test/overlays/`.
- Desktop host (`apps/desktop/src-tauri/src/overlay.rs`, `main.rs`) registers the hotkey while running and owns the `hidden` flag. Covers HK3, HK4 with Rust unit tests and `apps/desktop/e2e/overlay-windows.e2e.ts`.
- Edge cases: hotkey taken by another app (report `registered: false`, overlays keep running); hotkey changed while running (unregister old, register new); stop while hidden (reset); invalid stored value (reads as default).
