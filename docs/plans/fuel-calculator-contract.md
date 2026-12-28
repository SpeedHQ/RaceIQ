# Overlay menu (fuel calculator + race planner): contract

Plans: [backend](fuel-calculator-backend-plan.md) · [UI](fuel-calculator-ui-plan.md) · [desktop host](fuel-calculator-host-plan.md)

## Widget id

- `menu` replaces `fuelcalc` in `OVERLAY_WIDGETS` (`packages/shared/overlays/layout.ts`). `fuelcalc` no longer exists.
- `OVERLAY_WIDGET_SIZES.menu = { width: 56, height: 56 }`.
- `INTERACTIVE_OVERLAY_WIDGETS = ["menu"]`.
- Saved layouts: a placement with `widget: "fuelcalc"` parses as `widget: "menu"` with size `56×56`; everything else on the placement is kept.
- `menu` is a game-overlay widget only: it is not offered as an OBS/streaming browser source.

## Menu state

`POST /api/overlays/menu` body `{ "open": boolean }` → `204`. Invalid body → `400`.
The backend keeps one `menuOpen` flag. A change re-emits the host `apply` record. `menuOpen` resets to `false` when overlays stop, when edit mode starts, and when the layout has no enabled `menu` placement.

Host `apply` record gains `menuOpen: boolean` (missing → `false`).

## Host behaviour (`apps/desktop/src-tauri/src/overlay.rs`)

| State | Mouse | Activation / focus |
|---|---|---|
| Locked, menu closed | Click-through except over enabled `menu` rects | `WS_EX_NOACTIVATE`; after a click the foreground goes back to the game |
| Locked, menu open | Whole canvas takes the mouse | Activation allowed; canvas gets focus so the planner can be typed into |
| Menu open → closed | Back to rect mode | Foreground goes back to the game window |
| Editing | Unchanged | Unchanged |

While the menu is open, the canvas holding the foreground does not count as "left the game".

## Canvas UI

- `menu` widget: round icon button filling its placement. Click → `POST open:true` and show the menu.
- Menu: modal panel ≈ 960×640 CSS px, centred on the monitor holding the button, dimmed backdrop. Close: ✕ button, backdrop click, `Esc` → `POST open:false`.
- Tabs: **Fuel calculator** (calculator from the previous widget, always expanded) and **Race planner** (`RaceStrategyPlanner` from `@raceiq/race-strategy/ui` under `RaceStrategyHostProvider`, full create/edit/adopt).

## Fuel calculator rules (unchanged)

`GET /api/fuel-calculator` (`X-Game-Id`) → `FuelCalculatorBaseline`; `computeFuelCalc` in `packages/shared/racing/fuel-calculator.ts`. Recorded fuel/lap → live fallback; time mode `ceil(time / avgLap) + 1`.

## Integration acceptance

- M1: locked overlay, click the menu button → menu opens centred on that monitor, overlay stays visible (no flicker).
- M2: menu open → typing works in planner inputs; clicks anywhere hit the menu/backdrop.
- M3: close (✕, backdrop, Esc) → game gets the foreground back; clicks outside the button reach the game again.
- M4: fuel calculator tab gives the same results as the old widget; race planner tab can create and adopt a plan.
- M5: a saved `fuelcalc` placement loads as a `menu` button.
