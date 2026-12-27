# AC Evo experiments contract

Status: implemented. M1 (Windows with AC Evo running) is still open.

ADR: [Decision record](../adr/0025-server-owned-experiment-runs.md)

Implementation plans: [UI](ac-evo-experiments-ui-plan.md), [backend](ac-evo-experiments-backend-plan.md)

## Problem

A driver cannot select a car in the new-experiment form until a setup file exists for it, and the form does not say why. Driver-focus experiments are blocked the same way although they need no setup. Recording also depends on the workspace page staying open, and any lap saved meanwhile joins the experiment, whatever its game, car or track.

## Scope

| Game | Included |
| --- | --- |
| AC Evo | Start flow, runs, setup detection, overlay widget and menu tab, Race Engineer callouts |
| ACC | Shared start flow and server-owned runs. No overlay or voice |
| F1 25 | Server-owned runs only, because page activation is removed for every game. The form and telemetry setup capture stay as they are |

Not included: Forza, comparison statistics, the setup value editor, AI prompts, voice input, automatic detection of the setup loaded in the game.

## Terms

- **Experiment:** one car on one exact track layout.
- **Base:** a version with a setup and no parent. The first base is v1.
- **Run:** a period in which matching laps are collected for one version.
- **Unassigned lap:** a lap that belongs to a run but to no version.
- **Clean lap:** a valid pace lap from an allowed session. Pit, out and in laps are not clean.

## Decisions

1. **Run length.** The minimum is 3 clean laps. Suggest 5 when the estimated lap time is 90 seconds or less, otherwise 3. The driver can end a run at any time. Fewer than 3 laps never gives a verdict.
2. **Setup copies.** Every setup version stores its file bytes and SHA-256. A changed file never alters an existing version.
3. **Confirming the setup.** RaceIQ cannot read which setup is loaded. A run for a setup version waits until the driver selects **I've loaded it**. Laps before that are unassigned.
4. **Sessions.** Practice, time attack and hot stint laps count. Qualifying, race and cruise laps can only be added manually. When the session type is unknown, ask at run start.
5. **Start and end.** The driver starts a run. It ends manually or when the car, track or layout changes. Pitting, a session restart or a lost game connection does not end it.
6. **Voice.** Speak at run start, rejected laps, target reached and setup found. Per-lap counting is a separate option, off by default. Voice follows the existing Race Engineer setting.
7. **Overlay.** Offer the widget once. Never add it to a layout automatically. The widget has buttons to confirm the setup, resume and end the run. Clicks outside interactive widgets still reach the game.
8. **Writes to the game folder.** RaceIQ adds or restores a file only after an explicit click. It never overwrites a file silently.

## Run state

```mermaid
stateDiagram-v2
  [*] --> waiting_setup: start with a setup version
  [*] --> recording: start without a setup
  waiting_setup --> recording: setup confirmed
  recording --> waiting_setup: HEAD changes
  waiting_setup --> paused: game lost or server restarted
  recording --> paused: game lost or server restarted
  paused --> waiting_setup: same identity, setup not confirmed
  paused --> recording: same identity, setup confirmed
  waiting_setup --> ended: End run or identity changed
  recording --> ended: End run or identity changed
  paused --> ended: End run or identity changed
```

- Only one run can be open in the app.
- State is stored in SQLite, so leaving the page has no effect.
- After a server restart the run is `paused`. It resumes when live game, car and exact track match. If identity cannot be confirmed, the driver chooses **Resume** or **End run**.
- Drill versions and runs without a base start in `recording`. F1 also starts in `recording`, because its setup comes from telemetry.

## API

Existing app authentication applies. Errors are `{ "error": string, "code": string }`. The UI translates by `code`.

### Run view

```ts
type RunState = "waiting-setup" | "recording" | "paused" | "ended";
type LapRejectReason =
  | "track-limits" | "car-reset" | "incomplete" | "game-invalid"
  | "pit-lap" | "session-type" | "unknown";

interface ExperimentRunView {
  id: number;
  revision: number;             // increases on every change
  experimentId: number;
  experimentName: string;
  gameId: "ac-evo" | "acc" | "f1-2025";
  version: {
    id: number; label: string; kind: "setup" | "drill";
    setupFileName: string | null; bestLapSec: number | null;
  } | null;
  comparedVersion: { id: number; label: string; bestLapSec: number | null } | null;
  state: RunState;
  pauseReason: "game-disconnected" | "restarted" | "identity-unknown" | null;
  endReason: "driver" | "identity-changed" | null;
  targetLaps: number;
  cleanLaps: number;            // confirmed clean laps on this version
  unassignedLapIds: number[];
  lastLap: { id: number; lapTimeSec: number; counted: boolean; reason: LapRejectReason | null } | null;
  changes: { label: string; from: string | null; to: string }[];
  verdict: "faster" | "slower" | "no-difference" | "not-enough-data" | null;
  verdictDeltaSec: number | null; // mean of version minus comparedVersion
  startedAt: string;
  endedAt: string | null;
}
```

`verdict` describes `version` against `comparedVersion` and is null when there is nothing to compare. It comes from the existing comparison code and is calculated when the target is reached and when the run ends.

| Operation | Request | Success | Errors |
| --- | --- | --- | --- |
| `GET /api/experiments/run` | none | `200 { run: ExperimentRunView \| null }`, open run only | none |
| `POST /api/experiments/:id/runs` | `{ versionId?: number, targetLaps?: number, allowUnknownSession?: boolean }`; version defaults to HEAD, target is 3–20 | `201 { run }` | `404 experiment-not-found`, `409 run-open`, `409 session-type-unknown`, `409 identity-mismatch`, `409 car-required`, `409 layout-required` |
| `POST /api/experiments/runs/:runId/confirm-setup` | `{ versionId: number }` | `200 { run }` | `404 run-not-found`, `409 version-changed`, `409 run-ended` |
| `POST /api/experiments/runs/:runId/resume` | none | `200 { run }` | `404 run-not-found`, `409 identity-mismatch`, `409 run-ended` |
| `POST /api/experiments/runs/:runId/end` | none | `200 { run }`; repeating it returns the ended run | `404 run-not-found` |
| `POST /api/experiments/runs/:runId/assign-laps` | `{ versionId: number, lapIds: number[] }` | `200 { run }` | `404 run-not-found`, `409 lap-not-unassigned` |

WebSocket sends `{ "type": "experiment-run-updated", "run": ExperimentRunView }` after each committed change. Clients ignore a revision that is not newer for the same run, and fetch `GET /api/experiments/run` after reconnecting. An ended run is sent once.

`POST /api/experiments/:id/activate` and `/deactivate` are removed with all callers.

### Experiment identity

`POST /api/experiments` requires `carId` and `trackId` for AC Evo. Brands Hatch GP and Indy share a setup folder, so a folder name is not a track identity. An experiment saved with names only (older rows and the F1 form) resolves its IDs from those names when a run starts. If the live session has another car or track, starting returns `identity-mismatch` and the experiment is not changed. A live session fills only what the names cannot resolve. Without one, starting returns `car-required` when the car is unknown and `layout-required` when the name maps to several layouts, and the UI asks for the layout. `POST /api/experiments` returns `400 wrong-car` when an AC Evo base setup names another car.

### Setup files

| Operation | Behavior |
| --- | --- |
| `GET /api/tunes/setup-files` | Adds `expectedDir: string`. Each car adds `carId`. Adds `trackOptions: { trackId, folder, name }[]`, one per layout |
| `POST /api/tunes/place-setup` | Same name and same bytes: `200`, `placed: false`. Same name and different bytes: save as `name (2).ext`, `201`, `placed: true`, returning the actual name |
| `POST /api/tunes/:id/place` | Copies a library setup to `{ trackFolder }`. Returns the `place-setup` response. `409 no-source-file` or `409 edits-not-exportable`, the latter with `fields: string[]`; `{ useOriginal: true }` copies the unedited import |
| `GET /api/tunes` | Adds `gameFile: "present" \| "library-only" \| "not-exportable"` to AC Evo and ACC rows |
| `GET /api/experiments/:id/setup-candidates` | `{ candidates: { path, fileName, trackFolder, modifiedAt, match: "exact" \| "shared-folder" \| "other-track", change: "new" \| "modified", versionId: number \| null }[] }`. Only files for this car, changed since the experiment was created |
| `POST /api/experiments/:id/versions/:versionId/restore-setup` | Writes the stored copy back beside the changed file under a new name. Returns `{ path }`. `409 no-stored-copy` for older versions whose file was already gone |

A `modified` candidate becomes a version through the existing `POST /api/experiments/:id/bases` or as a child of the changed version with `{ parentVersionId }`. The first base becomes HEAD even if `setHead` is omitted.

### Example

```json
{
  "type": "experiment-run-updated",
  "run": {
    "id": 12, "revision": 7, "experimentId": 4, "experimentName": "M4 GT3 @ Brands Hatch Indy",
    "gameId": "ac-evo",
    "version": { "id": 31, "label": "v2", "kind": "setup", "setupFileName": "race_v2.carsetup", "bestLapSec": 46.702 },
    "comparedVersion": { "id": 30, "label": "v1", "bestLapSec": 46.812 },
    "state": "recording", "pauseReason": null, "endReason": null,
    "targetLaps": 5, "cleanLaps": 2, "unassignedLapIds": [901],
    "lastLap": { "id": 904, "lapTimeSec": 46.655, "counted": false, "reason": "track-limits" },
    "changes": [{ "label": "Front anti-roll bar", "from": "3", "to": "2" }],
    "verdict": null, "verdictDeltaSec": null, "startedAt": "2026-12-23T10:00:00.000Z", "endedAt": null
  }
}
```

## Acceptance criteria

| ID | Observable result |
| --- | --- |
| A1 | A car with no setup files can start an experiment in either focus |
| A2 | A setup saved in the game appears while the checklist waits; **Use as base** creates v1 as HEAD |
| A3 | A library setup starts an experiment and its file exists in the game folder |
| A4 | A dropped file works in the start flow and in Add base |
| A5 | Setup chat without a base offers **Add setup** and does not show an error |
| A6 | Every blocked action shows its reason as text; keyboard and 360 px layouts work |
| A7 | Deferred: F1 checklist. Existing F1 create and capture must still work |
| A8 | Leaving or closing the workspace does not stop a run |
| A9 | A lap from another game, car or track is never added |
| A10 | Page, overlay and voice use the same clean-lap count |
| A11 | Safety and spotter calls are always spoken before experiment calls |
| A12 | After a server restart, a run resumes on matching identity or is visibly paused |
| A13 | A missing setup folder shows the path RaceIQ actually reads |
| A14 | A GP lap never joins an Indy experiment |
| A15 | Laps before **I've loaded it** do not count toward the version |
| A16 | Overwriting a setup file does not change an existing version; the driver can save it as a new version or restore the original |
| A17 | Qualifying, race and cruise laps are not added automatically |
| A18 | No verdict appears before 3 clean laps on both versions |
| A19 | Unassigned laps can be added to the confirmed version |
| A20 | The driver can confirm the setup, resume and end a run from the overlay widget. Clicks outside interactive widgets reach the game |

## Edge cases

| ID | Case | Handling | Criteria |
| --- | --- | --- | --- |
| X1 | Setup folder missing | Show `expectedDir`; **Add later** works; keep checking | A1, A13 |
| X2 | Setup saved for another track | Offer **Copy to this track**; never use it silently | A2, A4 |
| X3 | Wrong game, corrupt file or wrong car | Reject with the reason; keep the form's other values | A4, A6 |
| X4 | Dropped file does not name its car | Ask for the car | A4 |
| X5 | Same filename, different content | Save under a new name and show that name | A3, A4 |
| X6 | Library setup was edited | Patch writable fields; otherwise list the blocked fields and offer the original | A3 |
| X7 | Library setup was typed in by hand | Show why it cannot be copied | A3, A6 |
| X8 | HEAD changes during a run | Return to `waiting-setup`; count starts again for the new version | A15 |
| X9 | Confirm sent for an old version | `409 version-changed`; show the current version | A15 |
| X10 | Second run is started | `409 run-open`; link to the open run | A8 |
| X11 | Car, track or layout changes | End the run before the new session's first lap is saved | A9, A14 |
| X12 | Invalid lap has no specific reason | Say "That lap doesn't count" | A10 |
| X13 | WebSocket misses an update | Refetch on reconnect; ignore old revisions | A10 |
| X14 | Setup file is still being written | Offer it only after size and hash are stable across two scans | A2 |
| X15 | Laps were driven before the base existed | Stay unassigned until the driver adds them | A15, A19 |
| X16 | Stored copy is missing for an old version | At startup, copy the current file only if it has not changed since the version was created; otherwise the version has no stored copy | A16 |
| X17 | **End run** is clicked in the widget by accident | Ask in the widget: **End run** or **Keep going**. The run stays open until the driver confirms | A20 |
| X18 | A widget action fails or RaceIQ is not connected | Keep the current state, show the reason in the widget and enable the button again | A20 |

## E2E scenarios

These run through the real server and browser with an isolated `DATA_DIR` and setup folder. Telemetry comes from replayed AC Evo recordings. Existing recordings cover identity and laps; the implementer must confirm that one contains a practice-type session with at least 3 clean laps, or add one through `raceiq-fixtures`.

| ID | Setup and action | Expected | Covers |
| --- | --- | --- | --- |
| E1 | Empty and missing setup folder; create in both focuses | Workspace opens with checklist; real path shown | A1, A5, A6, A13, X1 |
| E2 | Leave checklist open; write a file in two parts, then another for a different track | Only the finished file appears; base becomes v1 and HEAD; other-track file offers a copy | A2, X2, X14 |
| E3 | Start from original, edited, non-exportable and hand-entered library setups | Correct file in folder, or a visible reason | A3, X5, X6, X7 |
| E4 | Drop valid, corrupt, wrong-game, wrong-car and carless files in both places | Valid files work; others explain the problem | A4, X3, X4, X5 |
| E5 | Start a run, leave the workspace, replay laps | Laps are stored in the run | A8, A10, X10 |
| E6 | Replay another car, another track and another layout of the same circuit | No lap joins; run ends | A9, A14, X11 |
| E7 | Restart the server during a run; reconnect with matching, then unknown identity | Resumes; then stays paused with both actions | A12, X13 |
| E8 | Drive before confirming, confirm, add the earlier laps, then change HEAD | Counts change only after each driver action | A15, A19, X8, X9, X15 |
| E9 | Overwrite v1's file; save as a new version; restore the original | v1 copy is unchanged; both files exist | A16, X16 |
| E10 | Replay practice, race and unknown sessions; end one run at 2 laps and one at 3 | Correct laps counted; no early verdict | A17, A18, X12 |
| E11 | Open page and overlay together; capture spoken lines; trigger a spotter call at target lap | Same count everywhere; spotter line first | A10, A11 |
| E12 | Create ACC and F1 experiments and record a run | Existing creation and F1 capture still work | A1, A7, A8 |
| E13 | Complete E1 and E4 by keyboard, and at 360 px | Every step reachable; reasons visible | A6 |
| E14 | In the overlay page: confirm setup, resume, choose **End run**, keep going, then end. Repeat one action with the server stopped. Check the clickable area with the widget enabled, disabled and hidden | Run state changes once per action; failure shows a reason; only visible interactive widgets take clicks | A20, X17, X18 |
| M1 | Windows, AC Evo running: confirm setup and end a run from the widget, then from the menu tab; click beside the widget | Buttons work, the game keeps or regains focus, and other clicks reach the game | A10, A15, A20 |

M1 is a manual check by the user. The widget buttons and the menu tab do not ship until it passes. The widget may ship first without buttons.

## Completion

- E1–E13 pass against the real UI and backend. Results are recorded below.
- `bun run typecheck` and `bun run lint` pass.
- Mocked UI checks do not count as completion.

Results:

| Scenarios | Evidence |
| --- | --- |
| E1–E5, E9, E12–E14 | Pass in `packages/setups/test/e2e/ac-evo-start-and-run.spec.ts`, against the real UI and server |
| E5–E8, E10, E11 | Pass in `apps/backend/test/experiments/runs/run-pipeline.test.ts`, with real routes, pipeline and database |
| E11 | Speech priority is tested in `packages/live-engineer-core/test/`. The page and overlay are not compared side by side; both read the same run view |
| E14 | The clickable area is covered by the Rust overlay tests. Clicking through to the running game is part of M1 |

- The run pipeline tests use generated laps on a recorded AC Evo packet. No available AC Evo recording has a practice session with three clean laps.
- M1 is not done. The overlay buttons stay off in release builds until it passes.
