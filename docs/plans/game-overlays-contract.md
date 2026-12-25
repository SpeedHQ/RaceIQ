# Game instrument overlays contract

Status: agreed. Overlays live in the existing Tauri desktop host (`apps/desktop/`), shipped on Windows as a new download beside the unchanged standalone `raceiq.exe`; see [options](game-overlays-options.md#packaging-decision).

The [active layout per game contract](overlay-active-layout-contract.md) replaces the single stored layout and `/api/overlays/layout` described here.

Plans: [Backend and host](game-overlays-backend-plan.md), [UI](game-overlays-ui-plan.md).

## Outcome

Drivers pick instrument widgets, arrange them once, and see them either as OBS browser sources (phase 1) or as one transparent overlay layer over the game, drawn by the RaceIQ desktop app on Windows (phase 2). Both use the same widget components and the same saved layout.

## 1. Widget page (existing, extended)

`GET /overlay?widget=<id>&unit=<metric|imperial>[&opacity=<0.2..1>]`

| Parameter | Values | Rule |
| --- | --- | --- |
| `widget` | existing (incl. #604): `driving`, `inputs`, `steering`, `timing`, `laps`, `pace`, `sectors`, `standings`, `nearby`, `tires`, `fuel`, `damage`, `ers`, `trackmap`, `gforce`, `weather`, `distance`, `recap`; new: `relative`, `delta`, `session`, `flags`. `sectors`, `tires`, `fuel` and `trackmap` keep their #604 ids and gain this contract's semantics and states. | Unknown or missing value renders `driving` (unchanged behaviour). |
| `unit` | `metric`, `imperial` | Anything else renders `metric` (unchanged). |
| `opacity` | number 0.2..1 | Opacity of the widget content. Missing or invalid renders 1. |

The page background is transparent in every case.

### Widget data

- Widgets read only the live telemetry schema, frame (including `frame.context.sectors` and `frame.context.pit`) and view already sent over `/ws`. No widget-specific endpoint is added. Exception: `trackmap` loads outline geometry once per track from the existing read-only routes `GET /api/track-boundaries/:trackId?gameId=<game>` and `GET /api/iracing-assets/tracks/:trackId`.
- A widget whose required semantics are absent from the active schema renders the `unsupported` state; while no frame has arrived it renders `waiting`. It never substitutes another channel.
- A value the driver cannot derive in the client without duplicating authoritative telemetry logic (fuel per lap, laps of fuel remaining, gaps on track, delta to best, sector state, flags) must arrive from the server as a schema semantic or an existing `frame.context` field. If a new widget needs a value the server does not publish, the backend adds it; the client does not compute it.

Required semantics per new widget are fixed by backend task B1 and recorded in the table below before UI work on that widget starts.

| Widget | Shows | Required semantics | Size (px) |
| --- | --- | --- | --- |
| `relative` | Cars nearest on track, with gap in seconds | `race.race-position`. F1 25: `race.competitor.position`, `race.competitor.driver-name`, `timing.competitor.gap-to-ahead`. AC Evo: `timing.gap-ahead-ms`, `timing.gap-behind-ms`. iRacing: `race.competitor.position`, `race.competitor.driver-name`, `race.competitor.track-location`, `race.competitor.is-pace-car`, `timing.competitor.relative-gap` (new, derived by the server from `timing.competitor.estimated-time` and `timing.competitor.lap-fraction`). ACC and FM 2023 do not report competitor timing: `unsupported`. | 420 × 260 |
| `delta` | Live delta bar to best lap | `context.sectors.deltaToBest`, `context.sectors.estimatedLap`, `context.sectors.bestLapTime` (server reference-lap interpolation, same for every game; the existing `deltaToBestS` gate applies), `timing.current-lap`. | 640 × 80 |
| `fuel` | Fuel level, use per lap, laps remaining | `fuel.fuel`, `context.pit.fuelPerLap`, `context.pit.fuelLapsRemaining`; optional `fuel.fuel-capacity` (FM 2023 does not report it, so the level stays in the native fraction unit declared by the `fuel.fuel` definition). | 420 × 200 |
| `tires` | Per-wheel temperature, pressure and wear | `tires.tire-wear`, `tires.tire-pressure`, and the temperature channels the game reports: `tire.temperature.surface.representative`, `tire.temperature.core`, `tire.temperature.carcass.left`, `tire.temperature.carcass.middle`, `tire.temperature.carcass.right`. Each is shown under its own label and none substitutes for another. A channel whose definition has `mappingStatus` `unavailable` (for example FM 2023 pressure, ACC wear, iRacing temperature and pressure) is hidden; the widget is `unsupported` only when no temperature, pressure or wear channel remains. | 420 × 320 |
| `trackmap` | Track outline with the driver's position | `identity.track-id`, and `motion.position-x` with `motion.position-z` (FM 2023, F1 25, ACC, AC Evo) or `timing.lap-fraction` (iRacing, which reports no world position). The outline is not on `/ws`; it comes from the existing read-only routes `GET /api/track-boundaries/:trackId?gameId=<game>` (FM 2023, F1 25, ACC, AC Evo) and `GET /api/iracing-assets/tracks/:trackId` (iRacing SVG). | 420 × 420 |
| `sectors` | Current, last and best sector times | `context.sectors.sectorCount`, `context.sectors.currentSector`, `context.sectors.currentSectorTime`, `context.sectors.currentTimes`, `context.sectors.lastTimes`, `context.sectors.bestTimes`, `context.sectors.lastLapTime`, `context.sectors.bestLapTime` (server sector tracker, every game), `timing.lap-number`. | 640 × 120 |
| `session` | Session type, time or laps remaining | `session.session-type`, then the remaining-time or laps channels the game reports: `timing.session-time-left-ms` (F1 25, ACC, AC Evo), `timing.session-time-remain` (iRacing), `session.laps-remaining` (iRacing), `timing.total-laps` with `timing.lap-number` (F1 25, ACC, AC Evo, iRacing). FM 2023 reports none: `unsupported`. | 420 × 120 |
| `brakepoints` | Countdown to the reference lap's next braking point and braking result | `context.inputMarkers`; see [practice overlays contract](practice-overlays-contract.md) | 420 × 160 |
| `throttlepoints` | Countdown to the reference lap's next throttle pickup and pickup result | `context.inputMarkers`; see [practice overlays contract](practice-overlays-contract.md) | 420 × 160 |
| `pit` | Laps until pit stop and the limiting factor | `context.pit`; see [practice overlays contract](practice-overlays-contract.md) | 420 × 200 |
| `electronics` | TC level, TC cut, ABS level, live TC/ABS intervention, DRS and hybrid battery charge | `electronics.traction-control-level`, `electronics.tc-cut` or `electronics.tc-cut-level`, `electronics.abs-level`, `electronics.tc-active` or `electronics.tc-intervention`, `electronics.abs-active` or `electronics.abs-intervention`, `aero.drs-active`, `fuel.battery-charge-fraction`. Needs one mapped; a missing channel renders a dash. | 420 × 200 |
| `flags` | Active flag | One channel per game, each interpreted in its own native encoding: `race.flag-status` (ACC, AC Evo), `diagnostics.vehicle-fia-flags` with `race.safety-car-status` (F1 25), `session.session-flags` (iRacing). FM 2023 reports no flags: `unsupported`. | 420 × 120 |

## 2. Saved layout

One layout per installation, independent of game. Stored in `settings.json`.

```ts
interface OverlayLayoutV1 {
  version: 1;
  unit: "metric" | "imperial";
  placements: OverlayPlacement[]; // at most 24
}

interface OverlayPlacement {
  id: string;            // UUID, assigned by the client, stable for the placement's life
  widget: OverlayWidget; // any id from section 1
  enabled: boolean;      // false: kept in the layout, not drawn
  monitor: string | null; // host-reported monitor id; null = primary
  x: number;             // integer physical px, relative to the monitor's origin
  y: number;
  width: number;         // integer, 80..3840
  height: number;        // integer, 40..2160
  opacity: number;       // 0.2..1
}
```

| Operation | Request | Response |
| --- | --- | --- |
| `GET /api/overlays/layout` | none | `200 OverlayLayoutV1`. With nothing saved: `{ version: 1, unit: "metric", placements: [] }`. |
| `PUT /api/overlays/layout` | full `OverlayLayoutV1` | `200` with the stored layout. `400 { error: "invalid-layout" }` when validation fails; nothing is stored. |

Rules:

- `PUT` replaces the whole layout. Last write wins.
- Duplicate `id` values, unknown `widget` ids, out-of-range numbers or more than 24 placements fail validation.
- The same widget may appear in several placements.
- Every stored change, whatever its origin (client `PUT`, including one saved from the in-page overlay editor), broadcasts `{ "type": "overlay-layout-updated" }` on `/ws`. Clients refetch.
- No `X-Game-Id` header is required; the layout is not game data.
- Origin rules apply unchanged. Sign-in is not required for the overlay page's reads: `GET` on `/ws`, `/api/overlays/layout`, `/api/overlays/host`, `/api/sessions`, `/api/sessions/:id/recap` and `/api/track-{outline,boundaries,sector-boundaries}/:trackId` (`PUBLIC_OVERLAY_READS` in `apps/backend/src/runtime/http-access.ts`), so OBS browser sources need no login. `PUT` and every other route keep dashboard authentication.

Example:

```json
{
  "version": 1,
  "unit": "metric",
  "placements": [
    { "id": "6f0c1c1e-6d0b-4d6e-9a54-0c1b1f2f9a10", "widget": "relative", "enabled": true, "monitor": null, "x": 40, "y": 620, "width": 420, "height": 260, "opacity": 0.9 }
  ]
}
```

## 3. Overlay host (phase 2)

The overlay host is the existing Tauri desktop app. It already starts and supervises the Bun backend (`apps/desktop/src-tauri/src/backend.rs`); the overlay is one extra window of that same process. There is no second executable.

Available only when the `gameOverlays` release feature is enabled.

```ts
interface OverlayHostStatus {
  state: "unsupported" | "stopped" | "starting" | "running" | "failed";
  reason?: "platform" | "feature-disabled" | "no-desktop-host" | "window-error";
  editing: boolean;
}
```

| Operation | Request | Response |
| --- | --- | --- |
| `GET /api/overlays/host` | none | `200 OverlayHostStatus` |
| `POST /api/overlays/host/start` | none | `200 OverlayHostStatus`; idempotent while `starting` or `running`. `409 { error: "unsupported" }` when `state` is `unsupported`. |
| `POST /api/overlays/host/stop` | none | `200 OverlayHostStatus`; idempotent. |
| `POST /api/overlays/host/editing` | `{ "editing": boolean }` | `200 OverlayHostStatus`. `409 { error: "not-running" }` unless `running`. |

Every status change broadcasts `{ "type": "overlay-host-status", "status": OverlayHostStatus }` on `/ws`.

The dashboard stays the only control surface for starting and stopping overlays. Start, stop and edit go through these routes, so they work from the desktop window, a browser on the same PC, or another device. The main window page keeps no Tauri IPC capabilities.

State rules:

- `unsupported` is fixed for the process lifetime: not Windows (`platform`), feature off (`feature-disabled`), or the backend was not started by an overlay-capable desktop host (`no-desktop-host`: `raceiq.exe`, `bun run dev`, headless servers).
- `failed`/`window-error` means the host reported that it could not create or update an overlay window. `start` retries.
- The overlay window runs in the host process, not the backend. Opening, closing or failing it never stops or delays telemetry capture.
- The overlay window closes before the host starts its existing graceful backend shutdown.
- Whether overlays were running is remembered, so they start with RaceIQ next time.

### Host channel

The backend and host already talk over the backend's stdio: the backend prints a standalone JSON `raceiq-ready` record on stdout, the desktop update messages travel both ways as JSON lines, and closing stdin (EOF) asks the backend to shut down. Overlay messages extend that channel; no socket, port or IPC capability is added.

- The host advertises support by launching the backend with `RACEIQ_DESKTOP_OVERLAYS=1` (Windows only). Without it the backend reports `no-desktop-host`.
- Backend → host: one standalone JSON line on stdout with `type` `raceiq-overlay`. The host ignores other stdout lines, as it does today.
- Host → backend: one JSON line on stdin. The desktop update channel's stdin reader handles `raceiq-update-*` lines and passes every other JSON object to the overlay host channel.

| Direction | Message | Meaning |
| --- | --- | --- |
| backend → host | `{ "type": "raceiq-overlay", "protocolVersion": 1, "command": "apply", "running": boolean, "editing": boolean, "gameProcesses": string[], "layout": OverlayLayoutV1 }` | Reconcile the overlay window: none while `running` is false, otherwise the one `overlay-canvas` window. It is shown while `editing`, or while some placement is `enabled` and the foreground window belongs to `gameProcesses`. `gameProcesses` lists every registered game's executable names, lower-case without `.exe`; a host that receives none treats it as empty. Sent on start, stop, edit toggle and every stored layout change. |
| host → backend | `{ "type": "overlay-applied", "monitors": [{ "id": string, "width": number, "height": number, "primary": boolean }] }` | The window matches the last `apply`. Moves `starting` to `running`. |
| host → backend | `{ "type": "overlay-editing", "editing": boolean }` | The user pressed the edit hotkey, or pressed Alt+F4 on the canvas while editing (`false`). |
| host → backend | `{ "type": "overlay-error", "code": "window-error", "message": string }` | Window creation or update failed; the host has closed the overlay window. |

The overlay window loads only `<backend origin>/overlay?monitors=<JSON>` (the public overlay route; `monitors` selects the canvas instead of one `widget`). The host takes that origin from its own validated `raceiq-ready` URL, never from an overlay message. `monitors` is a JSON array of `{ id: string, primary: boolean, x: number, y: number, width: number, height: number }`, one per connected monitor, in physical pixels with `x`/`y` relative to the window's top-left. The page may receive it already parsed or as a string, and divides physical pixels by `window.devicePixelRatio` for CSS pixels. A placement's `monitor` id resolves against this list; an unknown id falls back to the primary monitor, then the first. The canvas page has no Tauri IPC capabilities; it talks to the backend over the HTTP API (`/api/overlays/layout`, `/api/overlays/host/editing`).

## 4. Edit mode

- The overlay is one borderless, transparent, always-on-top, skip-taskbar window titled "RaceIQ overlays", spanning the union of all monitors and hosting a single web view that draws every enabled placement.
- Not editing: the window ignores cursor events (click-through), so input reaches the game. It is shown only while some placement is `enabled` and the foreground window belongs to a process in `gameProcesses`; alt-tabbing out of the game hides it. The host polls the foreground window every 250 ms and keeps the current state when there is no foreground window.
- Editing: the window is always shown, takes focus and captures the mouse, and the page dims the screen. Everything is edited in the page: drag a widget to move it, drag its corner handle to resize it. An in-page panel adds placements from the widget catalog, enables, disables and removes them, and has **Save**, **Discard** and **Done**. Nothing is stored until **Save**, which uses `PUT /api/overlays/layout` and broadcasts as in section 2. **Done** saves a dirty draft, then sets `editing` to `false` with `POST /api/overlays/host/editing`.
- Alt+F4 on the canvas while editing ends edit mode (the host sends `overlay-editing` `false`); it does not close the window.
- The edit hotkey is `Ctrl+Shift+O`. If another application already holds it, overlays still run and editing is toggled from the dashboard only.

## 5. Hide hotkey

Lets the driver hide overlays that cover a game menu, then bring them back, without leaving the game.

- Format (`packages/shared/overlays/hotkey.ts`, `isOverlayHideHotkey`): one or more modifiers in the order `Ctrl`, `Alt`, `Shift`, `Super`, then one key `A`–`Z`, `0`–`9` or `F1`–`F24`, joined by `+` (e.g. `Alt+1`, `Ctrl+Shift+H`). It may not equal the edit hotkey `Ctrl+Shift+O`. Default `Alt+1`.
- Storage: `settings.json` `overlayHideHotkey`; an invalid stored value reads as the default. The generic settings `PUT` strips the field.
- `OverlayHostStatus` gains `hideHotkey: string` (stored value) and `hideHotkeyRegistered: boolean`, present in every status (`GET /api/overlays/host`, `overlay-host-status` broadcasts, route responses), including `unsupported`.
- `OverlayHostStatus` also carries `monitors: { id, width, height, primary }[]` from the host's last `overlay-applied` (empty until overlays run, cleared on stop); a changed list is broadcast. The dashboard layout preview draws one panel per monitor and falls back to a single 1920×1080 primary screen when the list is empty.
- `POST /api/overlays/host/hide-hotkey/suspend` with `{ "suspended": boolean }` → `204`. While suspended and active, `apply` omits `hideHotkey`, so the host releases the shortcut and the dashboard can record a key press that equals the current hotkey. Saving a hotkey or stopping overlays clears the suspension; a host receiving an `apply` with `running: true` and no `hideHotkey` unregisters any registered hide shortcut.
- `PUT /api/overlays/host/hide-hotkey` with `{ "hotkey": string }`: invalid body or hotkey → `400 { "error": string }`, nothing stored. Valid → stored, `hideHotkeyRegistered` reset to `true`, `overlay-host-status` broadcast, `200` with the status. While `starting` or `running`, the backend sends a fresh `apply`. Accepted in every state.
- `apply` gains `"hideHotkey": string`. The host registers it as a global shortcut only while `running` is true, re-registers when it changes, and unregisters it when `running` becomes false. A host receiving no `hideHotkey` registers none. Registration uses the shortcut parser of `tauri-plugin-global-shortcut` (which accepts this format).
- After each registration attempt caused by an `apply` (first `running` apply, or a changed `hideHotkey`), the host sends `{ "type": "overlay-hide-hotkey", "hotkey": string, "registered": boolean }`. The backend sets `hideHotkeyRegistered` from it only when `hotkey` equals the stored value, and broadcasts on change. Stop resets it to `true`.
- Pressing the hotkey while running cycles shown → hidden → editing → shown. Shown → hidden sets a host-local `hidden` flag. Hidden → editing clears `hidden` and sends `overlay-editing` `true`. Editing → shown sends `overlay-editing` `false`. Shown = `editing` OR (NOT `hidden` AND some placement enabled AND game in front). `hidden` resets to false when `running` becomes false. Edit mode ignores `hidden`. The key press does not reach the game (Windows global hotkey behavior).
- If another application holds the hotkey, overlays run normally; the dashboard shows that the hotkey is unavailable so the driver can pick another.

Acceptance:

- HK1: fresh install status reports `hideHotkey: "Alt+1"`, `hideHotkeyRegistered: true`.
- HK2: `PUT` with `Ctrl+Shift+H` persists across backend restart and appears in the next `apply`; `PUT` with `Shift+Alt+1`, `1`, `Alt+Enter` or `Ctrl+Shift+O` returns `400` and leaves the stored value.
- HK3: in the desktop app with overlays running and the game in front, pressing the hotkey hides the canvas; the second press enters edit mode; the third ends edit mode and shows the canvas. Stopping and restarting overlays shows them again.
- HK4: while editing, the canvas stays shown regardless of `hidden`.
- HK5: a host `overlay-hide-hotkey` with `registered: false` for the stored hotkey makes the dashboard show the unavailable warning; a stale hotkey's report is ignored.
- HK6: the dashboard records a new hotkey from a key press, saves it, and a second tab reflects it without reload.

## Integration acceptance criteria

- IC1: every widget id in section 1 renders at `/overlay` with a transparent background, in `live`, `waiting` and `unsupported` states, against replayed telemetry.
- IC2: a widget opened for a game whose schema lacks a required semantic shows `unsupported` and no fabricated value.
- IC3: a layout saved in the dashboard is returned unchanged by `GET /api/overlays/layout` after a backend restart.
- IC4: an invalid `PUT` returns `400` and leaves the stored layout unchanged.
- IC5: a second dashboard tab reflects a layout change without reload.
- IC6 (phase 2): in the Windows desktop app, starting overlays from the dashboard creates one topmost, transparent, click-through `overlay-canvas` window spanning all monitors, drawing each enabled placement at its saved bounds; disabling a placement stops it being drawn.
- IC7 (phase 2): moving or resizing a widget in edit mode and pressing **Save** updates the layout shown in the dashboard, and the position survives a restart of RaceIQ.
- IC8 (phase 2): an overlay window failure leaves telemetry recording running and the dashboard shows the `failed` state with a retry action.
- IC9 (phase 2): when the backend runs outside the Windows desktop app, or the feature is off, the dashboard offers browser sources only and no start control.
