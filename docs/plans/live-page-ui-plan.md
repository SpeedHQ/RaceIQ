# Live page: lap building with pit timeline (UI plan)

Design: `docs/mockups/matrix-accent/live2.html#2` (local mockup, not shipped). Look and tokens: `apps/client/DESIGN.md`. UI only: every value comes from the live store and the race strategy snapshot the client already receives. No server change, so there is no contract document.

## Scope

- One live page for every game at `/live`, replacing the bodies of `ForzaLiveDashboard`, `F1LiveDashboard`, `AccLiveDashboard`, `LMULiveDashboard` and `IRacingLiveDashboard`. `/iracing/live` renders the same page.
- First screen, as in the mockup: delta with current and estimated lap and the track map; sectors; gear, speed and pedals; laps with the lap chart; pit call; race timeline.
- Below the first screen, in the same cards, everything today's pages show that the mockup does not. Nothing is lost.

Out of scope: position after the stop and the cars around it (nothing calculates it), a service countdown, overlays, Spectate, chart restyling.

## Layout

| Workspace | Layout |
|---|---|
| ≥1180px | Left column delta, sectors, inputs; right column laps; full-width bottom row pit call + timeline. First screen fits the visible height; the lap list scrolls in its card. |
| 768–1179px | Same order, narrower; the page may scroll |
| <768px | One column: delta, pit call, sectors, inputs, timeline as a list, laps |

Digits have fixed-width places. No card changes size or position while driving, on a lap change, or between pit states.

## Tasks

| ID | Task |
|---|---|
| L1 | `LivePage` in `apps/client/src/components/live/`: header (track, car, position, lap, time left, **Race plan**, **Radio**), first-screen grid, slot for game cards below |
| L2 | Delta card: `sectors.deltaToBest` shown only with a `deltaReference`; estimated lap `—` when 0; `LiveTrackMap` unchanged |
| L3 | Sector cards, inputs card, laps card with the existing `LapTimeChart` and `RecordedLaps` data and Replay link |
| L4 | `packages/race-strategy/ui`: one hook for the pit call and the timeline, using the same derived state as `PitEstimate` (stops from `upcomingStopLaps`, window from the adherence model, or from `pit` without a plan, fuel limit = current lap + `fuelLapsRemaining`) |
| L5 | Pit call card and timeline card, plus the list form for phones |
| L6 | Existing controls keep working: plan picker, plan dialog, return to original plan, auto plan status, saving error |
| L7 | Cards below: tires and plan adherence, damage and repair, race events, and per game: F1 weather, ERS, aero, damage and grid; LMU player data and opponents; iRacing car data and connection state |
| L8 | Pit status reads the player's own `view.race.pitStatus`. Today it reads the first competitor; fix with a test that fails without it |
| L9 | Remove the old dashboard bodies and the components only they used, including unused parts of `components/telemetry/` |
| L10 | Stories per state, tests, English texts then all locales, `UNRELEASED.md`, `DESIGN.md`, user guides that name the old page |

## States

| ID | Case | Behavior |
|---|---|---|
| E1 | Before the stop | "Pit in N laps", window under it; timeline shows now, windows, stops, fuel limit, finish |
| E2 | Window open | Call says the window is open and its last lap |
| E3 | Stop due this lap | Card turns to the pit color with **Pit this lap**; same size |
| E4 | In the pits | Fuel to add and tires to change; no countdown |
| E5 | Last stint | No further stop; laps spare or short to the finish |
| E6 | Fuel does not reach the stop or the finish | Shortfall in laps, shown in the call and at the fuel limit mark |
| E7 | No plan | Fuel based window from `pit`; the timeline keeps its place and offers **Race plan** |
| E8 | Practice or qualifying | Laps of fuel left; no stops or finish |
| E9 | Timed race | Finish lap from the server's estimate; unknown → no finish mark, never a guess |
| E10 | Game sends no fuel or wear | "Not sent by {game}" in place; no empty numbers, no zeros |
| E11 | Paused | Last values stay; no jump |
| E12 | Waiting for data | `NoDataView`; LMU keeps its opponents; iRacing its connection text |
| E13 | Another game's data arrives | Page for the selected game waits, as today |
| E14 | Long names, 100+ laps, 4+ stops | Text shortens; marks never overlap: label moves to the second row, then only the next stop keeps its label |
| E15 | iRacing data older than 1 s | Marked stale, as today |

## Acceptance and checks

| ID | Result | Checked by |
|---|---|---|
| V1 | First screen matches the mockup and fits without page scroll at 1671×1306, 1440×900 and 1280×800 | Real app with recorded telemetry replayed, all sizes |
| V2 | E1–E10, E14 show the described text | Unit tests on the hook and cards; stories |
| V3 | E11–E13, E15 behave as today | Existing tests kept and extended |
| V4 | Plan picker, dialog and return to original work | `live-quick-plan` journey, existing strategy tests |
| V5 | Every value from L7 is still on the page for its game | Per-game tests |
| V6 | No layout movement from E1 through E5 | Box positions compared in the running app |
| V7 | No sideways scroll at 1000 and 390px; keyboard reaches every control | Real app |

The end-to-end scenario is the existing `packages/race-strategy/test/e2e/live-quick-plan.spec.ts`: open `/live`, receive telemetry, choose a plan, see the call and the timeline update. No new journey.
