# Spectate dock edit mode: UI plan

Implements the client side of the [shared contract](spectate-dock-edit-contract.md). Server work is in the [backend plan](spectate-dock-edit-backend-plan.md).

## Outcome

On desktop, Spectate and Replay get an **Edit dock** mode:

- A catalog of dockable panels opens over the 3D scene. Each card shows a live preview of current replay data.
- The driver adds panels by selecting **Add** or by dragging a card into the dock.
- Each docked panel can be removed.
- **Done**, or leaving the page, saves the dock. **Esc** discards the draft.

The dock is the existing custom `SpectateWorkspace`, extended. No layout package is added.

## Scope

**Owned files:**

- `packages/lap-replay/ui/SpectateWorkspace.tsx`
- `packages/lap-replay/ui/SpectateView.tsx`
- `packages/lap-replay/ui/SpectateAnalytics.tsx`
- `packages/lap-replay/ui/panel-dock.ts` (new)
- `packages/lap-replay/ui/SpectateDockCatalog.tsx` (new)
- `packages/lap-replay/contracts/host.ts`
- `packages/lap-replay/contracts/messages.ts`
- `apps/client/messages/*.json`
- `packages/lap-replay/test/unit/panel-dock.test.ts` (new)
- `packages/lap-replay/test/e2e/analyse/dock-edit.spec.ts` (new)
- `apps/client/src/stories/SpectateDockCatalog.stories.tsx` (new)
- `UNRELEASED.md`
- `docs/user-guides/spectate-view.md`

**Out of scope:**

- Mobile docking. Narrow viewports keep today's tabs and get no Edit button; the mobile layout ignores `docked`.
- Free-form 2D tiling.
- More than one instance of the same panel.

## Catalog

|Panel|Id (Spectate / Replay)|In the dock by default|Live preview|
|---|---|---|---|
|Telemetry|`spectate-telemetry-panel` / `replay-telemetry-panel`|yes|yes|
|Car layout|`spectate-2d-panel` / `replay-car-panel`|yes|yes|
|Data|`spectate-data-panel` / `replay-data-panel`|yes|yes|
|Segments (Replay only)|`replay-segments-panel`|yes|yes|
|Insights|`spectate-insights-panel` / `replay-insights-panel`|yes|yes|
|AI analysis|`spectate-ai-panel` / `replay-ai-panel`|yes|**no**, because opening it can start a paid analysis|
|Section analysis widgets: delta, grip, braking, throttle, corner phases, apex, coasting, shifts, handling, wheel slip, ERS, tires|`<prefix>-analytics-<widget>`|no|yes|

Panel availability rules stay as they are today: opponent laps hide Car, Data, Insights and AI.

## Tasks

- **U-T1 — dock helpers** (`panel-dock.ts`): `dockedPanelIds`, `addToDock` and `removeFromDock` implement contract D1–D4 as pure functions. *Done.*
- **U-T2 — contract type:** add `docked?: string[]` to `ReplayPanelLayout`. *Done.*
- **U-T3 — analytics widgets:**
  - `SpectateAnalytics` takes `only?: AnalyticsWidget` and renders one group, or the delta, without the section title. It shows a "No data in this section" message when that group has no data. *Done.*
  - Analytics windows and per-lap stats are cached in WeakMaps, so many widgets and previews compute them once. *Done.*
  - Add a `SpectateAnalyticsPanel` wrapper that subscribes to the controller snapshot.
- **U-T4 — workspace dock:**
  - `SpectateWorkspacePanel` gains `defaultDocked?` and `preview?`.
  - `parseLayout` keeps `docked`.
  - Tabs, columns and closed tabs render only docked panels. Drag, reorder and stacking keep working.
  - Dropping a catalog card stacks it above or below a panel, places it after a column header, or adds it at the end.
- **U-T5 — edit mode state:**
  - Entering edit mode snapshots the layout and the set of open panels. While editing, layout writes stay local with no settings PUT.
  - Done commits the layout once.
  - Esc, when no drag is active, restores the snapshot and the panels' open state.
  - Unmounting, or the viewport becoming narrow, commits the layout.
- **U-T6 — catalog overlay** (`SpectateDockCatalog.tsx`):
  - An absolute layer over `<main>` shows a title, a hint, and Cancel and Done buttons.
  - A grid of cards shows each undocked panel. Every card has an Add button and a scaled, `inert` live preview. The preview renders only while the card is on screen (IntersectionObserver).
  - When every panel is docked, the overlay shows an empty-state message.
- **U-T7 — header controls:** an Edit dock / Done toggle in the desktop panel header. In edit mode each tab gets a remove (X) button labelled "Remove {panel}".
- **U-T8 — copy:** add the ten `spectate_dock_*` keys to the contract and to all 16 locale files. *Done.*
- **U-T9 — SpectateView:**
  - Build the catalog: existing panels plus the analytics widgets, with `defaultDocked: false`.
  - Widget open state lives in a local-storage list.
  - The AI panel gets `preview: null`.
- **U-T10 — docs:** add an `UNRELEASED.md` Features bullet and update the Spectate user guide.

## Acceptance criteria

- **AC1:** On desktop, the panel header shows an Edit dock button. Narrow viewports do not.
- **AC2:** Edit dock opens the catalog over the 3D scene and lists only panels that are not docked.
- **AC3:** Catalog previews show the current replay values (for example, the braking widget's brake point), and they update as playback moves.
- **AC4:** Selecting Add docks the panel and opens it as a new column, and its card leaves the catalog.
- **AC5:** Dragging a card onto the lower half of an open panel stacks the new panel below it. Dropping on a column header places it beside that column.
- **AC6:** The remove button undocks a panel: its tab disappears and its card returns to the catalog.
- **AC7:** Done closes the catalog and saves the layout to settings (contract C1 and C3).
- **AC8:** Esc discards every add, remove and reorder made since entering edit mode, including which panels are open. Nothing is written to settings (C4).
- **AC9:** A layout saved before this change shows the same panels as before, and no analytics widget is docked (D1, C2).
- **AC10:** Superseded by revision 2 (D11): the AI panel is pinned and never appears in the catalog, so it cannot start an analysis from a preview.
- **AC11:** All new copy comes from Paraglide messages in every locale.

## Edge cases

|Case|Handling|Criterion|
|---|---|---|
|Legacy layout without `docked`|Default set via `dockedPanelIds`|AC9|
|Every panel removed|Rail width 0; the header keeps the Edit button; the catalog shows every panel|AC6|
|Removing a stacked panel|Removed from its stack; a one-member stack is dropped|AC6, D4|
|Panel unavailable this session but in `docked`|Kept in the saved list, not rendered|D2|
|Esc pressed during a tab drag|Cancels the drag only, not edit mode|AC8|
|Viewport becomes narrow while editing|The draft is committed and edit mode ends|AC1, AC7|
|Leaving the page while editing|The draft is committed on unmount|AC7|
|Catalog card dropped on the catalog itself|No-op|AC5|
|Catalog card dropped on a closed tab|Added at the end of the dock|AC5|
|Many previews at once|Only on-screen cards render; analytics are cached per lap|AC3|

## E2E

Specs live in `packages/lap-replay/test/e2e/analyse/` and run against the seeded server. They use `resetPanelLayouts` and `savedPanelLayout` from `@raceiq/e2e-support/support/panel-layouts`.

- **E1** (`dock-edit.spec.ts`, desktop 1600×1000, fm-2023 compare pair, `view=spectate`):
  1. Reset layouts, open Spectate, and assert the Edit button is present (AC1).
  2. Assert `docked` is absent from the saved layout and no widget tab is present (AC9, C2).
  3. Select Edit dock and assert `[data-dock-catalog]` is visible and lists `spectate-analytics-braking` but not `spectate-telemetry-panel` (AC2).
  4. Seek playback, then assert the braking card's preview text changes (AC3).
  5. Select Add for braking: its tab appears and it is open, and the card is gone (AC4).
  6. Drag the throttle card onto the lower half of `#spectate-telemetry-panel` and assert the column holds `[telemetry, throttle]` (AC5).
  7. Remove Insights: its tab disappears and its card reappears (AC6).
  8. Assert the saved layout is still unchanged on the server (C4 during editing).
  9. Select Done and assert the catalog is gone and `savedPanelLayout().docked` contains braking and throttle but not Insights (AC7, C1).
  10. Open a fresh browser context and assert the same tabs appear (C3).
  11. Edit again, add the grip widget, press Esc, and assert grip is not docked and the server layout is unchanged (AC8, C4).
  12. Assert the AI card shows the no-preview copy and no AI request was made (AC10).
- **E2** (same spec, 700×1000): the Edit button is not rendered (AC1).
- **Unit** (`test/unit/panel-dock.test.ts`): `dockedPanelIds`, `addToDock` and `removeFromDock` cover D1–D4, including keeping ids the session cannot show.
- **Storybook:** a `SpectateDockCatalog` story with populated and empty states, for visual review.

## Verification

1. `bun run typecheck`
2. `bun run lint`
3. `bun test packages/lap-replay/test/unit/panel-dock.test.ts`
4. The lap-replay E2E filtered to `dock-edit.spec.ts`, plus the existing `panel-stack`, `tab-order` and `workspace` specs as regression checks.
5. `bun test packages/tooling-release/test/changelog.test.ts --timeout 60000`

Completion requires every criterion above to pass in E2E.

## Revision 2: dynamic widgets and dock pages

Contract: [revision 2](spectate-dock-edit-contract.md#revision-2-dock-pages-and-the-pinned-ai-panel).

### Tasks

- **U-T11 — live and running widget data** (`ui/spectate-analytics.ts`, `ui/SpectateAnalytics.tsx`). This applies only to docked widgets (`only` set); the Data panel's section view does not change.
  - Each widget gets a **Now** strip with values at the car's position for A and B. The values come from the lap samples nearest the cursor, using the same channels as the section stats.
  - Each widget gets a **So far** row set: section stats from the section start to the cursor. At the section end they equal the section totals, which stay visible as `Section {value}` beside each row.
  - Corner phases highlights the current phase. Handling highlights the current balance state.
- **U-T12 — dock pages** (`ui/panel-dock.ts`, `ui/SpectateWorkspace.tsx`, `ui/SpectateView.tsx`):
  - A page strip in the desktop header shows page 1, the preset pages by translated name, and user pages as `Page {n}`.
  - Alt+1…8 switches pages when focus is not in a text field.
  - In edit mode, **New page** adds an empty page and keeps the catalog open, and **Delete page** removes the active page (except page 1).
  - Esc restores every page and the active page. Done commits them.
  - Switching pages outside edit mode saves `activePage`.
  - Which panels are open is shared across pages. Switching to a page whose docked panels are all closed opens them, so a page never shows only tabs.
- **U-T13 — pinned AI panel:** `SpectateWorkspacePanel.pinned` keeps the AI panel on every page, out of the catalog, and without a remove button.
- **U-T14 — copy:** the new `spectate_analytics_*`, `spectate_live_*` and `spectate_dock_page*` keys in every locale.
- **U-T15 — docs and stories:** update the `UNRELEASED.md` bullet and the user guide, and add Storybook stories for live widgets and pages.

### Acceptance criteria

- **AC12:** During playback inside one section, a widget's Now values change and its So far values grow. At the section end, So far equals the Section total.
- **AC13:** The page strip lists page 1, Corners and Car on a fresh layout, and selecting a page shows that page's docked panels.
- **AC14:** New page adds an empty page. Panels added to it stay on it, and Delete page removes it.
- **AC15:** Alt+2 switches to page 2.
- **AC16:** Done saves all pages and the active page (C5, C7). Esc restores the pages as they were (C4).
- **AC17:** The AI tab shows on every page, has no remove button and is never in the catalog (D11).
- **AC18:** A legacy layout without pages shows page 1 as before, plus the preset pages (D6, C8).

### Edge cases

|Case|Handling|Criterion|
|---|---|---|
|More than 8 pages|New page is disabled at 8; the server truncates extra pages|D8, AC14|
|`activePage` out of range|Page 1|D9|
|Deleting the active page|The page before it becomes active|D10, AC14|
|Game lacks a channel|The Now value shows `—`|AC12|
|Cursor outside every section|The Now strip still shows; So far shows `—`|AC12|
|Alt+digit in a text input|Ignored|AC15|
|Page switch while editing|Draft only; nothing is saved until Done|AC16|

### Revision 2 E2E

- **E3** (`dock-edit.spec.ts`, desktop): a fresh layout shows pages 1, Corners and Car (AC13, AC18). Then:
  1. Edit, New page, add braking, Done.
  2. Read the saved layout and assert the new page holds braking and `activePage` points to it (C5).
  3. Alt+1 returns to page 1 (AC15).
  4. A fresh context shows the same pages and active page (C7).
  5. Edit, delete the page, Esc: the page is back (AC16).
  6. The AI tab is present on every page, has no remove button and has no catalog card (AC17).
- **E4** (API): PUT 9 pages and read back 7, with the other layouts intact (C6). PUT a legacy layout and read it back without new fields (C8).
- **E5** (`dock-edit.spec.ts`): dock braking, play or seek within one section, and assert the Now values change and So far grows (AC12).
- **Unit:** page helpers in `panel-dock.test.ts`, and running and live readings in `spectate-analytics.test.ts`.

## Revision 3: default pages per game

Contract: [revision 3](spectate-dock-edit-contract.md#revision-3-default-pages-per-game).

- **U-T16 — widget availability:** `availableAnalyticsWidgets(pair)` in `SpectateAnalytics.tsx` returns the widgets whose channels the laps record:

  |Widget|Required|
  |---|---|
  |delta|a lap B with time-delta traces|
  |grip|`motion.acceleration-x` and `motion.acceleration-z`|
  |braking|`inputs.brake`|
  |throttle|`inputs.accel`|
  |phases|`inputs.brake` and `inputs.accel`|
  |apex|`motion.speed`|
  |coasting|`inputs.brake` and `inputs.accel`|
  |shifts|`inputs.gear`|
  |handling|the game's balance metric is available|
  |slip|`tires.tire-slip-ratio`|
  |ers|`fuel.ers-store-energy`, `fuel.ers-deployed` or `fuel.ers-harvested`|
  |tires|`tire.temperature.surface.representative`|

  `SpectateView` passes only available widgets to the workspace.
- **U-T17 — presets per game:** `SpectateView` holds a table keyed by game id. Every game gets the D6 default list; F1 25 also gets Hybrid (ERS, deployment by section, delta, throttle, gear and RPM). Each preset's docked list is filtered by U-T16.
- **U-T18 — hidden presets** (D13): the workspace page strip and Alt+number list only page 1, user pages, and pages whose preset is in the current game's list. Page indexes in the saved layout don't change.

### Acceptance criteria

- **AC19:** On a Forza pair, the strip shows Page 1, Corners and Car, and there is no ERS card in the catalog.
- **AC20:** On an F1 pair, the strip also shows Hybrid, and the Hybrid page docks the ERS widget.
- **AC21:** A layout saved with a Hybrid page and opened on Forza hides Hybrid, and the saved layout still holds it after another save.

### E2E

- **E6** (`dock-edit.spec.ts`): covers AC19 to AC21. Find an F1 pair with `getDistinctPair(request, "f1-2025")` and skip only if the seeded data has none.
- **Unit:** availability per channel set, presets per game, and hidden-preset index mapping.

## Revision 4: the catalog owns the widgets

Base panels keep their contents, and the dock widgets live in their own module.

- **Base panels:** `SpectateAnalytics.tsx` (the Data panel's section analysis) and `SpectateDataPanel.tsx` match `HEAD`. `spectate-analytics.ts` keeps its behaviour; the only allowed change is adding `export` to helpers the widgets reuse.
- **`SpectateView.tsx`** holds no widget ids, widget lists, presets or widget open state. It passes one `dock={{ pair, controller, segments }}` prop to the workspace and sets `pinned` on the AI panel.
- **`packages/lap-replay/ui/dock-widgets/`** owns everything else:
  - `catalog.ts`: widget ids, titles, availability (U-T16) and presets per game (U-T17).
  - `readings.ts`: running and live readings (U-T11 engine).
  - `DockWidget.tsx`: the Now and So far widget UI.
  - `useDockWidgets.tsx`: builds the widget panels and presets from `dock` and owns the widgets' open state.
- **`SpectateWorkspace`** merges the base panels with `useDockWidgets(dock)` when `dock` is set.
- **Acceptance:** `git diff HEAD -- packages/lap-replay/ui/SpectateAnalytics.tsx packages/lap-replay/ui/SpectateDataPanel.tsx` is empty. `SpectateView.tsx` contains no `analytics-` ids. Every earlier criterion and E2E scenario still passes.
- **AI panel always on the right** (revises U-T13 and contract D11): the AI panel is not page content. Its column is fixed at the far right of the rail and its tab is fixed at the right end of the header. It never takes part in a page's `order`, `stacks`, drag, drop or stacking. A tab or card dropped next to it lands before it. It keeps its own width and open state, which don't change with pages.

## Revision 5: the AI button is always rightmost

- **U-T19:** the AI tab is the rightmost header item whether AI is open or closed.
  - **Closed:** the rail keeps an empty strip `closedWidth` wide at its far right, directly under the AI tab, and clicking the strip opens AI. Open tabs stay aligned with their columns within 1px.
  - **Open:** the AI column is fixed at the far right, as in revision 4.
  - **Narrow screens:** AI stays the last tab.
- **AC22:** with AI closed or open, `[data-panel-toggle$="-ai-panel"]` is the rightmost header toggle. The `tab-order` and `workspace` alignment specs still pass.
- **E7** (`dock-edit.spec.ts`): with AI closed, the AI toggle's right edge is at or right of every other toggle's right edge. Open AI and check again.
- **U-T20:** the AI toggle looks clearly different from the page strip buttons and the panel tabs. It is a distinct action button that uses the existing host `Button` with an accent outline and the AI icon already used elsewhere for AI Analysis, if one exists. It keeps `data-panel-toggle`, `aria-pressed` and `aria-expanded`, and its open state stays visible (filled when open). Page buttons keep the tab style.
- **AC23:** the AI toggle's computed style (border, background or font weight) differs from a `[data-dock-page]` button in the same state.

## Revision 6: panels managed only through the catalog

This revision supersedes the header-tab behaviour from revisions 1, 4 and 5.

### Behaviour

- **Desktop header:** page strip (`[data-dock-pages]`), **Edit dock** (`[data-dock-edit]`), and **AI Analysis** at the far right (`[data-panel-toggle="<ai id>"]`, accent button). There are no tabs for any other panel at any width. No other element carries `data-panel-toggle`.
- **Docked means shown:** every docked panel on the active page is visible as a column or stack member. Desktop has no closed state. The workspace keeps each panel's `open` in sync with "docked on the active page" by calling `toggle`. Esc restores the layout, and open state follows from it.
- **Title bar:** each docked panel has a title bar `[data-panel-titlebar="<id>"]` with its label and its `headerControls`, which replace the old tab portal. In edit mode the title bar is the drag handle for reordering and stacking (same drop rules and the `[data-panel-drop]` and `[data-panel-drop-indicator]` hooks) and shows `[data-dock-remove="<id>"]`. Outside edit mode it cannot be dragged.
- **AI:** the header button toggles the AI column `section#<ai id>` at the far right, outside the rail (`[data-panel-pinned]`). When closed it takes no space and there is no strip. It is never page content.
- **Narrow / mobile (≤800px):** a top bar with the page strip and the AI button. The active page's docked panels are stacked vertically, each with its title bar, in page order. There is no editing and no catalog. AI opens below the panels.
- **Unchanged:** resize separators, rail width rules, `data-panel-width`, pages, presets, live widgets and the saved layout shape.

### Acceptance criteria

- **AC24:** no `[data-panel-toggle]` except AI at 1600px and at 390px.
- **AC25:** every docked panel on the active page is visible, with a title bar showing its label.
- **AC26:** in edit mode, dragging a title bar reorders and stacks, and the order persists after Done. Outside edit mode a title bar drag does nothing.
- **AC27:** a closed AI panel adds no width. The rail's right edge reaches the workspace's right edge.
- **AC28:** on mobile, the page strip switches pages and the panels stack vertically.

### Tests

The `tab-order`, `panel-stack`, `workspace` and `mobile` specs and `dock-edit` E1–E7 are rewritten from tabs to title bars, the catalog and pages. They keep what each tested: ordering, stacking, resizing, seeking and persistence.

## Revision 7: Current and Segment views, categorised catalog

UI only. The saved layout shape and the [contract](spectate-dock-edit-contract.md) do not change; new widget ids are ordinary panel ids.

- **Current packet widgets** (`dock-widgets/LiveWidgets.tsx`, ids `<prefix>-live-<widget>`): G-force circle with a one-second trail, driver inputs, gear & RPM, tire temperatures, suspension travel, slip ratio & angle. They read the packet at the cursor; four-wheel channels stay per wheel.
- **Segment widgets** (`dock-widgets/SegmentWidgets.tsx`, ids `<prefix>-segment-<widget>`): G-G, steering vs lateral G, RPM vs speed, brake vs longitudinal G and slip angle vs lateral G scatter plots, speed and input traces, and time-weighted input histograms. They use the section stats' windows. Axes are lap-wide; points redraw only when the segment changes, and the cursor marker sits on a separate canvas.
- **Pages:** every game starts with Current, Segment, Corners and Car; F1 25 adds Hybrid. Saved `pages` are untouched.
- **Catalog:** cards are grouped as Current packet, Segment plots, Segment traces, Section stats and Panels, with a filter chip per category and a name search.

### Acceptance criteria

- **AC29:** a fresh layout shows Page 1, Current, Segment, Corners, Car (F1 25 adds Hybrid).
- **AC30:** seeking inside a segment changes current-packet values but not the segment plot's points. Crossing a segment boundary changes the points.
- **AC31:** a widget is offered only when lap A or lap B recorded the channels it needs.
- **AC32:** the catalog lists its sections in category order. A category chip shows only that group, search narrows cards by name, and no match shows a status message.

### Tests

`dock-edit` covers AC29 (page strip), AC30 (segment points vs live inputs while seeking) and AC32 (catalog). `dock-widgets.test.ts` covers AC31, segment membership, time-weighted histograms, recording gaps and offset wrap. Storybook adds `CurrentPage`, `SectionPlotPage` and `CatalogCategories`.

## Revision 8: page management and edit drawer

Fixes the UX review of the page strip and edit mode. Boundary changes are in the [contract](spectate-dock-edit-contract.md#revision-8-page-management) (D8 revised, D15 to D17); the server side is B-T3 in the [backend plan](spectate-dock-edit-backend-plan.md).

- **Model** (`panel-dock.ts`): `MAX_DOCK_PAGES` is 20. `addPage` and `duplicatePage` take the stored name. New `uniquePageName`, `movePage`, `renamePage` and `restorePresets`.
- **Page strip** (`SpectateWorkspace.tsx`): tabs that do not fit are listed in a **More pages** menu and the active tab is scrolled into view. A tab's question shows in a tooltip on hover and keyboard focus. Custom tabs rename on double-click and reorder by dragging.
- **Actions menu:** Edit dock, New page, Rename page, Duplicate page, Move page left, Move page right, Restore built-in pages, Delete page. A disabled item shows its reason as a second line.
- **Edit session:** **Edit dock** on a built-in page edits a copy. A page made by New page or by that copy exists only once Done is pressed. Cancel or Esc with changes asks before discarding.
- **Edit drawer** (`SpectateDockCatalog.tsx`): the catalog is a fixed-width drawer on the scene's right edge, so the replay stays visible and cards do not reflow as the dock grows. It holds the only Cancel and Done. Page cards are gone from it.
- **Empty page:** shows a message and an **Add widgets** button.
- **Undo:** the delete notice floats over the workspace's bottom edge instead of sitting in the header.
- **Copy:** "Classic" is "Overview", "Current packet" is "Live", and the catalog says "widget" throughout.

### Acceptance criteria

- **AC33:** with 20 pages New page, Duplicate page and Edit dock on a built-in page are disabled and show the limit reason in the menu; below 20 they work.
- **AC34:** when the tabs do not fit, a **More pages** button lists the pages that are not fully visible; choosing one opens it and its tab is visible. The active tab is always visible after a page change or resize.
- **AC35:** **Edit dock** on a built-in page opens edit mode on "<name> copy" placed after it. Cancel leaves the page list as it was; Done keeps the copy. The built-in page is unchanged either way.
- **AC36:** New page followed by Cancel or Esc leaves no new page. Followed by Done it leaves a page with a stored name.
- **AC37:** Cancel or Esc after a change shows a "Discard changes?" prompt. **Keep editing** and Esc in the prompt return to edit mode with the changes; **Discard** restores the layout from before the edit. With no change, edit mode closes at once.
- **AC38:** a page with no widgets shows the empty state. On desktop **Add widgets** opens edit mode; on a narrow window it shows the widen-the-window reason and no button.
- **AC39:** after any built-in page is deleted, **Restore built-in pages** appears in the menu and puts back every deleted one, up to the limit, without changing the active page.
- **AC40:** a new page keeps its "Page N" name when another page is deleted. A copy is named "<source> copy", then "<source> copy 2".
- **AC41:** dragging a tab, or Move page left/right, changes the page order; the order survives a reload and the moved page stays active. Move left is disabled on the first page and Move right on the last.
- **AC42:** double-clicking a custom tab, or **Rename page**, turns it into a focused text field with the name selected. Enter or blur saves; Esc restores the old name without leaving edit mode; an empty name restores the old one. On a built-in page **Rename page** is disabled with its reason.
- **AC43:** the delete notice does not move the header, shows the whole page name, lasts 10 seconds, and pauses while hovered or focused.
- **AC44:** in edit mode the replay scene is visible beside the drawer, and the drawer's width is the same with 0 and with 5 docked widgets.
- **AC45:** edit mode shows one Done and one Cancel, both in the drawer header, which stays in view while the list scrolls.
- **AC46:** after Add, focus moves to the next card's Add button (the previous one for the last card, the search field when no card is left), and a status region announces the widget added or removed.
- **AC47:** on a narrow window Edit dock, New page and Duplicate page are disabled with the widen-the-window reason; Rename, Move, Restore and Delete work.
- **AC48:** category chip counts follow the search text.
- **AC49:** the catalog has no Pages section; the strip's first built-in tab reads "Overview"; the live category reads "Live".

### Edge cases

|Case|Handling|Criteria|
|---|---|---|
|Page saved without a name before this revision|Keeps the positional "Page N" label; renaming stores a name|AC40, AC42|
|New name collides with an existing page|`uniquePageName` picks the next free number|AC40|
|Source name near the 40-character limit|The copy name is cut to 40 characters before uniqueness is checked|AC40|
|Built-in page of another game hidden from the strip (D13)|Move and restore work on visible positions and leave hidden pages in `pages`|AC39, AC41|
|Restore needs more room than the limit allows|Restores in preset order until 20 pages exist|AC33, AC39|
|Delete while a rename is open|The rename closes without saving|AC42|
|Second delete before the first notice expires|The notice shows the latest delete; only it can be undone|AC43|
|Scene narrower than the drawer|The drawer takes the whole scene width|AC44|
|Window narrows during edit mode|Edit mode ends as it does today, keeping the layout from before the edit|AC36, AC47|
|Drag a tab and press Esc|The drag is cancelled, the order is unchanged and edit mode stays open|AC41|

### Revision 8 E2E

All in `packages/lap-replay/test/e2e/analyse/dock-edit.spec.ts`, against the seeded app.

|Scenario|Setup|Action|Expected|Covers|
|---|---|---|---|---|
|E8-1|Fresh layout, built-in page active|Edit dock, add a widget, Cancel, Discard; then Edit dock, add a widget, Done|First pass: page list unchanged. Second: "<name> copy" follows the built-in page, which still shows its preset|AC35, AC37, AC45|
|E8-2|Fresh layout|New page then Esc; New page, add a widget, Esc, Keep editing, Done|No page after the first Esc. One named page with the widget after Done|AC36, AC37, AC46|
|E8-3|Two custom pages|Rename one by double-click, move it left from the menu, drag the other, Done, open a fresh context|Names and order match in the fresh context|AC40, AC41, AC42, C10|
|E8-4|Fresh layout|Delete a built-in page, wait for the notice, Undo; delete again, Restore built-in pages|Header position unchanged while the notice shows. The page is back in preset order both times|AC39, AC43|
|E8-5|Pages added until 20 exist|Open the menu; resize to 900 px wide|New and Duplicate disabled with the limit text. More pages lists the clipped pages; choosing the last shows its tab|AC33, AC34|
|E8-6|Custom page with no widgets|View at desktop and at a narrow width|Empty state with Add widgets on desktop; reason text and disabled Edit/New/Duplicate when narrow|AC38, AC47|
|E8-7|Edit mode open|Add five widgets, type in search|Scene still visible, drawer width constant, chip counts follow the search, no Pages section|AC44, AC48, AC49|
|E8-8|Fresh layout|Delete a built-in page; let the notice run out; delete again and hover the notice past 10 s, then move away|The notice closes after 10 s, stays while hovered, closes 10 s after the pointer leaves, and the deletion is saved|AC39|

`panel-dock.test.ts` covers the model side of AC33, AC39, AC40 and AC41 and the name, hidden-page and limit edge cases. Storybook gains stories for the empty page, the More pages menu, the discard prompt and the drawer.

## Status

Revision 8 is implemented.

Evidence:

- `bun run typecheck`, `bun run lint` and `bun run typecheck:storybook` pass.
- `packages/lap-replay/test/unit` passes, including `panel-dock.test.ts`.
- The full lap-replay E2E (`lap-replay` and `lap-replay-webgpu` projects) passes against the compiled seeded server: 82 passed, 1 skipped (the F1 25 Hybrid scenario skips when seeded data has no F1 25 pair, as designed). This covers E8-1 to E8-8 and the repaired `mobile.spec.ts`, `workspace.spec.ts`, `panel-stack.spec.ts`, `tab-order.spec.ts` and Spectate specs.
- `mobile.spec.ts` checks that the phone scene keeps at least a third of the scene area, which is capped at 60% of the screen, instead of a fixed 250 px.
- The drag step of "Edit dock adds, removes, saves on Done and discards on Esc" waits for stable boxes and the drop indicator before releasing. "Dock pages: add, persist, switch, delete and discard" once lost its open Actions menu before the click and passed on retry; this did not recur in eight later runs.
- All 18 `SpectateDockCatalog` stories finish their play functions.
- An independent review passed; its five minor findings are fixed.

Accepted deviations:

- Page tabs are disabled during an edit session, so switching pages needs Done or Cancel first.
- The discard prompt appears when the layout object differs from the one captured at the start of the session, not on a content comparison. Adding a widget and removing it again still prompts.
- Unmounting the workspace during an edit session discards the session.
- Duplicating a copy names it "<name> copy copy".
