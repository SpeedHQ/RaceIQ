# Game instrument overlays: UI plan

Status: ready; [contract](game-overlays-contract.md) agreed. Background and option analysis: [options](game-overlays-options.md). Counterpart: [Backend and host plan](game-overlays-backend-plan.md).

## Scope

Owned here:

- New widgets on the existing `/overlay` page.
- Layout editing and overlay host controls in **Portable → Streaming**.
- Translations and the user guide.
- The shared end-to-end scenario definitions for this feature.

Not owned here: schema semantics, layout storage, the desktop app's overlay window, packaging.

## Owned files and components

| Area | Location |
| --- | --- |
| Widget rendering | `apps/client/src/components/streaming/StreamOverlay.tsx` and new sibling widget components |
| Widget data projection | `apps/client/src/lib/streaming-data.ts`, `apps/client/src/hooks/useOverlayData.ts` |
| URL parsing | `apps/client/src/lib/streaming-config.ts` (widget ids imported from the shared contract module after backend task B3) |
| Streaming tab | `apps/client/src/components/streaming/StreamingPage.tsx` |
| Server state | TanStack Query hooks over `client` from `apps/client/src/lib/rpc.ts`; WebSocket invalidation in `apps/client/src/stores/telemetry.ts` |
| Copy | `apps/client/messages/*.json`, every supported locale |
| User guide | `user-docs/guides/streaming-overlays.md` |

Reuse existing components first: track drawing from `apps/client/src/components/analyse/track-map/`, `InputGraph`, and shared controls in `apps/client/src/components/ui/`.

## Tasks

Phase 1:

- **U1. Widgets.** New: `relative`, `delta`, `session`, `flags`. Extended (ids from #604): `fuel`, `tires`, `trackmap`, `sectors`. Each projects from schema semantics only and implements `live`, `waiting`, `unsupported`, `stale` and `disconnected`. A widget starts once backend task B1 has fixed its semantics in the contract; until B2 lands, develop against schema fixtures that conform to the contract. Fixtures stay in tests and stories only.
- **U2. Streaming tab catalogue.** Previews and URL copy for the new widgets, with the per-game availability the schema reports.
- **U3. Layout editor.** List of placements with add, remove, enable, size and opacity; saves through `PUT /api/overlays/layout`; refetches on `overlay-layout-updated`.
- **U4. Copy and guide.** Paraglide messages in every locale; widget table and sizes in the user guide.

Phase 2:

- **U5. Overlay canvas page.** `/overlay?monitors=<JSON>` mode of the public overlay route: one transparent full-window page that draws every enabled placement at its saved bounds (physical px divided by `devicePixelRatio`). While editing it dims the screen, lets the driver drag widgets to move them and drag a corner handle to resize them, and shows an in-page panel with the catalog, per-placement enable and remove, **Save**, **Discard** and **Done**. It saves with `PUT /api/overlays/layout` and leaves edit mode with `POST /api/overlays/host/editing`. It has no Tauri IPC.
- **U6. Host controls.** Start, stop, edit toggle and status in the Streaming tab, driven by `GET /api/overlays/host` and `overlay-host-status`. The host controls and the layout editor render only when RaceIQ Desktop hosts the backend: when status is `unsupported` (browser-only or standalone server) both are absent and the tab offers only widget URLs. Retry action when `failed`.
- **U7. Guide.** In-game overlay section: borderless requirement, edit hotkey, why windows are not in OBS game capture.

U1–U4 need only backend B1 and B3. U5–U6 can be built against the contract while B6–B8 are in progress.

## Acceptance criteria

- UA1: each new widget renders at its contract size with a transparent page background.
- UA2: each new widget shows `unsupported` when the schema lacks a required semantic and `waiting` before the first frame; a single missing value inside an otherwise supported widget shows `—`.
- UA3: `unit` changes speed, distance, temperature, pressure and fuel volume units; no value is shown in the wrong unit.
- UA4: the Streaming tab lists all fifteen widgets with preview and a copyable URL.
- UA5: adding, editing and removing a placement persists and reappears after reload.
- UA6: a layout change made elsewhere appears without reload.
- UA7: a rejected save shows an error and keeps the user's unsaved edits on screen.
- UA8: every new string exists in every locale; no hard-coded copy.
- UA9 (phase 2): with the host `unsupported`, no start, stop or edit control is shown.
- UA10 (phase 2): start, stop and edit controls reflect host status changes pushed over WebSocket, including `failed` with retry.
- UA11 (phase 2): the canvas page shows the dimmed screen, move and resize handles and the editor panel only while editing; otherwise it draws widgets only.

## Edge cases

| # | Case | Expected behaviour | Handling | Affects |
| --- | --- | --- | --- | --- |
| UE1 | Game without the semantic (for example no competitor data) | Widget shows `unsupported`, never an empty list that looks live | Capability check against the schema before rendering | UA2 |
| UE2 | Telemetry stops mid-session | Widget goes `stale`, then `waiting`; last values are not frozen as live | Existing frame-age logic in `useOverlayData` | UA2 |
| UE3 | WebSocket reconnect | Widget returns to `live` without reload | Existing store reconnect | UA2 |
| UE4 | Track with no outline | `trackmap` shows `unsupported` for that track | Outline presence is part of the capability check | UA2 |
| UE5 | Unknown `widget` in URL | Renders `driving` (existing behaviour) | `parseOverlayConfig` unchanged | UA1 |
| UE6 | Layout with 24 placements | Add control disabled with an explanation | Limit read from the shared contract module | UA5 |
| UE7 | Two tabs edit at once | Later save wins; the other tab refetches and shows it | Query invalidation on broadcast; unsaved local edits are kept until saved or discarded | UA6, UA7 |
| UE8 | Older server without overlay routes | Streaming tab still offers widget URLs; layout editor hidden | Treat `404` as feature absent | UA4 |
| UE9 | Widget resized below its minimum on the canvas | Content scales down; nothing is clipped | Container-relative sizing | UA1, UA11 |
| UE10 | Overlay window fails while the tab is open | Status changes to `failed`; controls update | `overlay-host-status` handler | UA10 |
| UE11 | Dashboard opened from another device | Host controls act on the RaceIQ PC and say so | Copy only; no behaviour difference | UA10 |

## End-to-end scenarios

Shared definition for both plans. Extend the existing Playwright suite and its replayed-telemetry setup described in [E2E testing](../contributing/e2e-testing.md); the real backend serves the real client. No mocks stand in for the backend or the WebSocket. The Playwright harness runs a standalone server, so S3–S5 stub only `GET /api/overlays/host` as a stopped desktop host to reach the layout editor; the layout API stays real. The desktop host itself is covered by `apps/desktop/e2e/overlay-windows.e2e.ts`.

| # | Setup | Action | Expected | Covers |
| --- | --- | --- | --- | --- |
| S1 | Backend with a replayed session from a game that reports every semantic for the widget | Open `/overlay?widget=<id>` for each new widget | Widget reaches `live`; shown values match the replayed frame; page background is transparent | IC1, UA1, UA3, BA4 |
| S2 | Backend with a replayed session from a game lacking the semantic; then no telemetry | Open the same widgets | `unsupported`, then `waiting`; no numeric value shown; after replay stops, `stale` | IC2, UA2, UE1, UE2, UE4, BE12 |
| S3 | Fresh data directory | Open **Streaming**, add a placement, save, restart the backend, reload | Empty layout first; placement present after restart | IC3, UA4, UA5, BA1, BA2 |
| S4 | Two browser contexts on the Streaming tab; a `settings.json` containing one unknown widget id | Save a change in context A | Context B shows it without reload; the unknown placement is absent; exactly one broadcast observed | IC5, UA6, UE7, BE1, BE2 |
| S5 | Layout at 24 placements | Try to add in the UI; send an over-limit and a duplicate-id `PUT` through the API | Add disabled; `400 invalid-layout`; stored layout unchanged; UI keeps edits and shows the error | IC4, UA7, UE6, BA3 |
| S6 | Windows desktop app built with the feature on, dashboard password set, non-default port, two enabled placements | Press **Start** | One top-level `overlay-canvas` window titled "RaceIQ overlays" exists spanning all monitors with topmost, layered, transparent and click-through styles; it draws two live widgets at the saved bounds without a sign-in page; status `running`; a second **Start** creates no further windows; the same works when **Start** is pressed from a browser on another device | IC6, BA6, BE4, BE7, BE8, BE9, BE13, BE14, UA10, UE11 |
| S7 | S6 running | Enable editing; check the window stops being click-through and takes focus; drag a widget by a known offset and drag its corner to resize; press **Save**; disable one placement in the panel and **Save**; press Alt+F4 on the canvas; restart RaceIQ | Dashboard shows the new position and size after one update; the disabled widget is no longer drawn; Alt+F4 ends edit mode (window click-through again, still running); position survives restart; handles, dimming and panel only while editing | IC7, BA7, BE5, BE6, BE11, UA11 |
| S8 | S6 running with telemetry recording | Force a window failure; then press **Start**; then quit RaceIQ from the tray; separately, run with a host build that never answers `apply` | Recording continues and the lap is saved; status `failed`/`window-error` with retry; retry reaches `running`; overlay windows close before the backend drain and the drain completes; the silent host ends in `failed` | IC8, BA8, BA9, BE3, BE10, UE10 |
| S9 | Feature off; or `raceiq.exe`/`bun run dev:web` without the desktop app; or macOS desktop app | Open **Streaming** | No start, stop or edit control; browser-source URLs still offered; `start` through the API returns `409` with the matching reason | IC9, UA9, BA5, UE8 |

S6–S8 run on Windows only and inspect real windows through the operating system, not through the page. They need a Windows runner with a desktop session; if none is available the scenarios are reported as not run, and phase 2 is not complete.

## Verification

- Run S1–S5 for phase 1 and S6–S9 for phase 2 and record outcomes; completion requires all to pass against the real backend.
- Supplementary: unit tests for each widget projection in `apps/client/test/`, extending `streaming-data.test.ts` and `streaming-config.test.ts`; `bun run typecheck`; `cd apps/client && bun run lint`.
- Manual, reported as such: appearance in OBS as a browser source at the documented sizes; appearance over a real sim in borderless mode.

## Hide hotkey (contract section 5)

Implements the dashboard side of [contract section 5](game-overlays-contract.md#5-hide-hotkey).

- `OverlayHostControls` shows the hide hotkey with a record control (next key combination becomes the hotkey), a reset-to-default action, and a warning when `hideHotkeyRegistered` is false. Saves with `PUT /api/overlays/host/hide-hotkey`; status updates arrive through the existing `overlay-host-status` handler (HK6).
- Edge cases: Escape cancels recording; a key press without a modifier, or the edit hotkey, is rejected inline without saving; a `400` shows an error and keeps the previous value.
- User guide `user-docs/guides/streaming-overlays.md` documents the hotkey.
