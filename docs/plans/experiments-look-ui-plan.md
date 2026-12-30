# Experiments pages: UI plan

Contract: [experiments-look-contract.md](experiments-look-contract.md). Backend: [experiments-look-backend-plan.md](experiments-look-backend-plan.md).

## Scope

Rebuild the experiment list, the version page, the live test screen, the lap review and the new experiment dialog in the race engineer look. Charts, tire bars and track drawings keep their current drawing; only size and position change. Other games' limits and all experiment rules stay.

Chosen layouts: Version page, Runs list (test screen), Laps right (review).

## Tasks

- **U1 Version page** (`packages/setups/ui/tunes/ExperimentWorkspace.tsx`, `experiment/`). Version branches in a small column on the left, the selected version as a full page on the right: result against its parent, sectors, fuel, wear, top speed, and tabs for averages, laps and what changed. **Start run** opens the test screen.
- **U2 Test screen** (`LiveTestDashboard.tsx`, `run/`). Left: total clean laps, runs, tires. Middle: running lap time and track. Right: fuel, wear, top speed and the laps of the current run. The screen is the same for run 1 and every later run. It is the only place with test controls.
- **U3 Run states** on the same screen: load your setup, driving, in the pits, paused, target reached, ended. Target reached keeps counting and offers **Finish test**. **I changed the setup** leads to a new version, because no game reports the loaded setup.
- **U4 Other cars** on the track where the game sends them. The pit exit call sits on the track while the car is in the pits: "Wait" with the next car, or "Clear". Reuse the drawing in `LiveTrackMap`.
- **U5 Review overview** (`packages/session-analyse/ui/OverviewView.tsx`, `ExperimentReviewDashboard.tsx`). Left: map with the selected lap, what you changed, notes. Middle: **This version** or **Before and after**, consistency, fuel and tires. Right: tires and brakes, then laps grouped by run. The laps scroll inside their card and the run header stays at the top while its laps scroll. No lap bar at the top of the page.
- **U6 Review tabs** Issues, Coaching, Consistency and Analyse reuse the finished session pages.
- **U7 AI chat** keeps the experiment thread and tools (`TuneSetupChat`, `kind="experiment"`) on the version page and in the review. It never opens the lap or compare chat. In the review it also gets the open version and selected lap as context, and says so when that version is not the active one.
- **U8 List, new experiment and empty states**, then stories, 16 languages, `DESIGN.md`, the experiments guide and `UNRELEASED.md`.

## Must keep

Delete and restore of versions and branches, undo and history, focus switch with note, base setup steps, setup capture, import laps, unassigned laps, layout picker, changed setups, lap exclude, notes, the experiment guide, comparison between any two versions, the review links with `versionId` and `laps`, sector views, chat threads.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Laps without a run number | One group titled "Laps" | U-A4 |
| One run only | Header still shown | U-A4 |
| No clean laps | "No clean laps yet", no zeros | U-A1 |
| Value not sent | Existing "not available" text | U-A1 |
| Base version | No comparison; **Before and after** disabled | U-A4 |
| Selected lap deleted or excluded | Select the best lap left | U-A4 |
| Other cars missing or older than 2 seconds | No cars, no call | U-A3 |
| Page left during a test | Test goes on; open run card leads back | U-A2 |
| Setup version without a confirmed setup | "I've loaded it" stays required | U-A2 |

## Acceptance

- **U-A1** The version page shows results, branches and averages, and every action under "Must keep" works.
- **U-A2** All run states use one screen; laps past the target and later runs appear without a click.
- **U-A3** Other cars and the pit call show only with live positions.
- **U-A4** Review laps are grouped by run, headers stay visible while scrolling, and a lap click updates map and sectors by mouse and keyboard.
- **U-A5** At 1671x1306, 1440x900 and 1280x800 the pages fit without page scroll. Below 1000px they use one column without sideways scroll.
- **U-A6** The chat on both pages uses the experiment thread.

## Verification

Extend the experiment component tests in `packages/setups/test/unit` and `packages/session-analyse/test/unit` (U-A1 to U-A4, U-A6). Update the existing `apps/e2e/tests/tunes/experiments.spec.ts` journey without making it longer. Check U-A5 in a browser through Storybook and in the app with the shared scenario from the contract.

U1, U3, U5 to U8 can start on fixtures that match the contract. Run numbers in the app wait for the backend plan.
