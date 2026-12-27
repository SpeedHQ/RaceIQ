# Spectate dock edit mode: contract

Shared boundary between the [UI plan](spectate-dock-edit-ui-plan.md) and the [backend plan](spectate-dock-edit-backend-plan.md).

## Scope

Spectate and Replay desktop panel layouts gain a list of the panels that are in the dock. Edit mode adds panels to that list and removes them from it. The mobile layout does not change.

## Data: `ReplayPanelLayout`

Defined in `packages/lap-replay/contracts/host.ts` and validated on the server by `PanelLayoutSchema` in `packages/runtime-config/settings.ts`. Stored in `settings.json` under `panelLayouts[<key>]`, where the key is `spectate-panel-width` or `replay-panel-width`.

|Field|Type|Required|Meaning|
|---|---|---|---|
|`widths`|`Record<string, number>` (positive)|yes|Unchanged|
|`railWidth`|`number \| null`|yes|Unchanged|
|`railPanels`|`string[]`|no|Unchanged|
|`order`|`string[]`|no|Unchanged|
|`stacks`|`string[][]`|no|Unchanged|
|`heights`|`Record<string, number>`|no|Unchanged|
|`docked`|`string[]`|no|**New.** Panel ids in the dock, open or collapsed to a tab, in no particular order.|

### `docked` semantics

- **D1 — absent:** the dock holds every panel whose catalog entry has `defaultDocked !== false`. This matches layouts saved before this change, so existing users see the panels they see today.
- **D2 — present:** the dock holds exactly the listed ids that the current session can show. Ids it cannot show (for example, a panel hidden for opponent laps) are kept when the list is saved, so another session's dock is not pruned.
- **D3 — empty array:** the dock is empty and only the Edit button stays visible. This differs from absent.
- **D4 — removal:** removing a panel takes its id out of `docked` and out of every `stacks` entry. A stack left with one member is dropped.
- **D5 — older builds:** older builds strip the unknown `docked` field when they validate settings and fall back to D1. Nothing fails.

### Example

```json
{
  "widths": { "spectate-telemetry-panel": 420 },
  "railWidth": 700,
  "order": ["spectate-telemetry-panel", "spectate-analytics-braking"],
  "stacks": [["spectate-telemetry-panel", "spectate-analytics-braking"]],
  "docked": ["spectate-telemetry-panel", "spectate-analytics-braking", "spectate-data-panel"]
}
```

## API

There is no new endpoint. The layout travels through the existing settings read and write (`usePanelLayout` → settings PUT). Errors keep the existing settings behaviour: an invalid `panelLayouts` value is replaced by `{}`, through `.catch({})`.

## Integration acceptance criteria

- **C1:** A layout PUT with `docked` round-trips unchanged through a settings GET.
- **C2:** A layout without `docked` round-trips without gaining the field.
- **C3:** After edit mode adds or removes panels and Done is pressed, a fresh browser context with empty storage shows the same docked panels.
- **C4:** Pressing Esc in edit mode sends no settings write for the draft.

C1–C4 are checked by scenario E1 in the [UI plan](spectate-dock-edit-ui-plan.md#e2e).

## Revision 2: dock pages and the pinned AI panel

### Data

`ReplayPanelLayout` gains three optional fields. A page uses the same shape without `pages` and `activePage`:

```ts
type ReplayPanelPage = Omit<ReplayPanelLayout, "pages" | "activePage">;
```

|Field|Type|Required|Meaning|
|---|---|---|---|
|`preset`|`string`|no|Id of the built-in page this page started from (`corners`, `car`). The UI shows a translated name for it; user pages have no preset.|
|`pages`|`ReplayPanelPage[]`|no|Pages 2…n. The top-level fields are always page 1.|
|`activePage`|`integer >= 0`|no|Index of the page shown: 0 is page 1, 1 is `pages[0]`, and so on.|

### Page semantics

- **D6 — absent `pages`:** the dock has page 1 plus the built-in preset pages (`corners`, `car`), each docked with its preset list. This covers new users and layouts saved before pages existed.
- **D7 — present `pages`:** exactly these pages exist. `pages: []` means only page 1.
- **D8 — limit:** at most 8 pages in total, page 1 included. The server keeps the first 7 entries of `pages` and drops the rest, so the rest of the settings stay valid.
- **D9 — `activePage`:** values outside the page list mean page 1.
- **D10 — new and deleted pages:** a new page starts with `docked: []`. Page 1 cannot be deleted. Deleting the active page selects the page before it.
- **D11 — pinned AI panel:** the AI panel is not part of any page. It shows on every page, never appears in the catalog and cannot be removed. Its id in a saved `docked` list is ignored. Revision 4: it is a fixed column at the far right, outside every page's `order` and `stacks`, and can't be dragged, stacked or dropped onto.
- **D12 — older builds:** older builds strip `preset`, `pages` and `activePage` and show page 1 (D5 still holds).

### Integration acceptance criteria

- **C5:** A layout PUT with `pages`, `preset` and `activePage` round-trips unchanged through a settings GET.
- **C6:** A PUT with more than 7 `pages` entries is stored with the first 7. The settings stay valid and other layouts are kept.
- **C7:** After pages are added, filled and switched and Done is pressed, a fresh browser context shows the same pages and the same active page.
- **C8:** A layout without the new fields round-trips without gaining them.

C5–C8 are checked by scenarios E3 and E4 in the [UI plan](spectate-dock-edit-ui-plan.md#revision-2-e2e). Backend tasks for this revision are B-T2 in the [backend plan](spectate-dock-edit-backend-plan.md).

## Revision 3: default pages per game

- **D6 (revised):** when `pages` is absent, the preset pages come from the current game's default list: `basics` (two laps only), `current`, `corners`, `car`, `braking` and `traction` for every game, plus `hybrid` for F1 25. The former `segment` preset is retired; saved copies of it stay, and D13 hides a saved built-in one. A Compare layout that was never saved starts on `basics`. Each preset docks only the widgets this session's laps can show.
- **D13 — presets the game doesn't define:** a saved page whose `preset` isn't in the current game's default list is hidden from the page strip and from Alt+number, but stays in `pages` when the layout is saved. Pages without a preset (user pages) show in every game. A layout first saved in one game keeps that game's preset pages; another game's missing presets are not added afterwards.
- **D14 — widget availability:** a widget is available only when this session's laps record its channels (see the UI plan, revision 3). Unavailable widgets are hidden from the catalog and from pages, and stay in saved `docked` lists (D2).

## Revision 6: docked panels are always shown

- **Docked means shown:** on desktop and mobile, every panel docked on the active page is visible. There are no closed docked panels; a panel's open state is derived from the layout, not stored separately.
- **D11 (revised):** the AI panel takes no space when closed. Layout fields and saved shape are unchanged.

## Revision 8: page management

The saved layout shape does not change. Only the page limit and the meaning of `name` move.

- **D8 (revised) — limit:** at most 20 pages in total, page 1 included. The server keeps the first 19 entries of `pages` and drops the rest. The page strip no longer limits the count: pages that do not fit are reached from a **More pages** menu.
- **D15 — stored names:** every page the user creates is saved with a `name`. A new page is named "Page N" and a copy "<source> copy", made unique among the pages shown. Pages saved without a name before this revision keep the positional "Page N" label.
- **D16 — page order:** the user reorders pages by changing their position in `[page 1, ...pages]`. `activePage` follows the page that was active. No new field.
- **D17 — built-in pages:** a built-in page is never edited in place. **Edit dock** on one saves a copy and edits the copy.

### Integration acceptance criteria

- **C9:** A layout PUT with 19 `pages` entries round-trips unchanged; one with 25 is stored with the first 19, and other layouts are kept.
- **C10:** After a page is created, renamed, moved and Done is pressed, a fresh browser context shows the same names in the same order.

C9 is checked by B-AC6 in the [backend plan](spectate-dock-edit-backend-plan.md). C10 is checked by scenario E8-3 in the [UI plan](spectate-dock-edit-ui-plan.md#revision-8-page-management-and-edit-drawer).
