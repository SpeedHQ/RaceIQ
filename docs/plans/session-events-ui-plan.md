# Session events: UI plan

Contract: [session-events-contract.md](session-events-contract.md) · Backend: [session-events-backend-plan.md](session-events-backend-plan.md)

ADR: [Decision record](../adr/0025-session-events-derived-at-render.md)

Status: approved.

## Scope

Add an **Events** view (mockup tab 5) to `packages/sessions-page/ui` and keep the session table as a **List** view in the style of mockup tab 1: track outline, lap pace bars, gap to the driver's track record, and day headings when sorted by date. A switch in the toolbar picks the view. Events is the default; the choice is remembered on the device and can be set with `?view=events` or `?view=list`. Both views share search, tabs, favourites, selection, sorting, paging and **Show empty**. Every current action stays. Analyse and Replay pages do not change. UI work can start on typed fixtures; it must ship against the real API.

## Click behaviour

| Click | Result |
|---|---|
| Stage card, or its lap count | Opens that stage's lap table under the event. Click again to close |
| Another stage card | Swaps the open table |
| Attempt button in the table | Shows that attempt's laps |
| Analyse | Opens the existing debrief page for the recording holding the best lap, or the one with most laps |
| Replay on a lap | Opens the existing replay page |
| Checkbox | Selects every recording in the shown run. Does not open the card |
| Star | Favourites the first recording in the shown run. Does not open the card |
| Track map or event title | Nothing |

The open stage is kept in the URL, so Back from Analyse returns to it.

## Tasks

1. **Grouping.** Add a pure `buildSessionEvents(sessions, lapsBySession)` implementing the contract rules once. No component re-derives them.
2. **Event cards.** Newest event large, the rest compact. One, two or three stages share one component. A single stage uses the wide layout.
3. **Lap panel.** Reuse `SessionLapTable`, plus `RaceResultLedger`, opponent records and capture status from the current expanded row. Merge a run's recordings and keep each lap's own session ID.
4. **Corrections.** "Split into new event from here" in the panel, and "Merge with previous" when the previous event is at the same track. On failure restore the old grouping and show the error.
5. **Toolbar.** Keep Mine/Others, AC Evo activity, favourites, search and import. List column headers sort by date, track, laps, best lap and result; Events stays newest first, as in the mockup. Add "Show empty" for sessions with no laps. An event matches a filter when any of its recordings does.
6. **Selection bar.** Show it only when something is selected. Compare, export, cleanup and delete rules do not change.
7. **Result wording.** "Finished 4th" only for confirmed results. Provisional results read "Last seen running 9th".
8. **Pagination.** 25 events per page. Never split an event across pages.
9. **Copy and screenshots.** Add Paraglide messages for every locale. Update the Sessions screenshots and add an event-page case.

Free-roam runs keep their current row, listed as their own event.

## Acceptance criteria

- **U1** Grouping matches contract C1 to C6.
- **U2** Every row in the click table behaves as stated, by mouse and keyboard.
- **U3** Split and merge update the page and survive a reload.
- **U4** Every action on the current page is still available.
- **U5** Provisional results are never described as finished.
- **U6** Cards fit at 390px and 1440px with no page overflow.
- **U7** Empty sessions are hidden by default and appear with "Show empty".

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| No valid lap in a stage | "No timed lap"; lap table still opens | U2 |
| Still processing | Card shows progress, does not open, Analyse disabled | U2 |
| Raw telemetry removed | Laps open; Analyse and Replay disabled with a reason | U2 |
| Several attempts | Best run shown first, others as buttons | U1, U2 |
| New session arrives while a table is open | Table stays open, page does not jump | U2 |
| URL names a stage that no longer exists | Ignore it, show the page closed | U2 |
| Split or merge fails | Restore grouping, show the error | U3 |
| Unknown session type | One-stage event labelled "Session" | U1 |

## Verification

New Playwright specs in `packages/sessions-page/test/e2e/`, using the real server and database with disposable sessions.

| Scenario | Covers |
|---|---|
| Seed full weekend, abandoned start, two races, reconnects, native IDs and unknown type; check events, stages and attempts | U1, C1 to C4, C6 |
| Click and keyboard through every row of the click table; go to Analyse and Back | U2 |
| Split, reload, merge, reload; then force a failed request | U3, C5 |
| Compare two laps, export, favourite, note, cleanup, delete | U4 |
| Confirmed and provisional race results | U5 |
| Full page at 390px and 1440px, screenshots reviewed | U6 |
| Session with no laps, "Show empty" off and on | U7 |
| Processing, telemetry removed, no valid lap, stale URL, session arriving live | Edge cases |

One unit test file covers the grouping boundaries that are slow to seed: exactly 30 minutes, 2 versus 3 completed laps, and equal timestamps.

Run the specs, then `bun run screenshots --grep <case-name>` and `bun run typecheck`.

## Order

Agree the contract, then build backend and UI in parallel. Joint E2E for C1 to C6 runs last and is owned by this plan. Neither plan is complete until it passes.
