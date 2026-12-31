# Standings from the screen: backend and desktop shell plan

Status: approved 2026-12-31. Task B0 decides whether each game goes ahead.

Contract: [shared contract](screen-standings-ocr-contract.md) · [UI plan](screen-standings-ocr-ui-plan.md) · ADR: [0038](../adr/0038-read-standings-from-the-screen.md)

All types, limits, criteria (A), edge cases (E) and scenarios (T) are defined in the contract.

## Approach

- **Capture:** Windows Graphics Capture of the game window, in the Tauri shell. It needs no injection into the game.
- **OCR:** two PP-OCR recognition models from PaddleOCR (Apache-2.0), run in the shell through ONNX Runtime with the Rust `ort` crate, one thread each. **Use the CPU provider only and do not enable the crate's `api-22` feature or its automatic device selection.** With `ort` 2.0.0-rc.15 on a Mac, that default returned wrong text without an error: `-4.0` was read as `-40`. Each game has its own layout: row and column ratios within the chosen region, so text detection is not needed.
  - Every cell except the name uses the English PP-OCRv5 mobile model (`en_PP-OCRv5_rec_mobile`, 7.9 MB). In the shell's own code on the test video frames, PP-OCRv4 passed only 92% of Forza and 81% of AC Evo positions at the confidence limit, and 71% of AC Evo penalties against 99.8%.
  - Names use the PP-OCRv4 mobile model (`ch_PP-OCRv4_rec_infer`, 10.9 MB). PP-OCRv5 read far fewer names correctly in a 300-row test: 34 against 220.
  - The build downloads both models and Microsoft's CPU `onnxruntime.dll` with pinned SHA-256 values, because the repository does not accept files of 5 MB or more. Windows loads the DLL by its full path. It needs the Visual C++ runtime; without it the status is `capture-failed`.
  - Gaps, positions, car numbers and visible penalties are read twice a second, names once a second. Cells are not skipped when they look unchanged: a test could not show that this catches every change.
- **Validation:** a pure function plus a small state holder in the backend.
- **Engineer:** existing gap trend and race field code, with one more source for Forza and extra cars for AC Evo.

Recognition test on one YouTube video of each game, at two frames per second. Forza was 1080p; AC Evo was 720p, where a board row is only 18 pixels high.

| Measure | Forza | AC Evo |
|---|---|---|
| Board found | 17 parts, 452 s | 23 parts, 823 s |
| Frames read | 922 | 1,670 |
| Gaps accepted, sign must be read | 91% | 39% |
| Gaps accepted with the contract's rules, PP-OCRv4 | 98% | 80% |
| Gaps accepted with the contract's rules, PP-OCRv5 | 98.6% | 95.2% |
| Accepted PP-OCRv4 gaps checked by eye | 98 of 98 correct | 97 of 98 correct |
| Accepted PP-OCRv5 gaps checked by eye | 150 of 150 correct | 150 of 150 correct |
| Wrong names, single read | 1.4% | 4.2% |
| Wrong names, after voting | 0.6% | 1.5% |
| Correct names, single read | 98.6% | 38% |
| Correct names, after voting | 96.5% | 38% |

- The two models gave different digits for 53 AC Evo gaps and no Forza gaps. By eye, PP-OCRv5 was right in 48 of the 53. Its 5 errors were each 0.1 s; PP-OCRv4 often read `6` as `5`, usually a 1 s error.
- Name rows in the table use PP-OCRv4.
- The Forza 98% used a confidence limit of 0.7 and removed one stray symbol before the sign, as an approximation of restricted output.
- The wrong AC Evo gap was a `6` read as `5`, off by 0.1 s. A second sample contained a similar error of 1 s, which the outlier check is meant to catch.
- Some AC Evo name errors come from car number `1` read as `11`.
- Voting removes wrong names but does not add correct ones. Most AC Evo names at 720p stay below the confidence limit.
- Voting was simulated without the restart rule. Compression makes video harder to read than direct capture.

Overhead of both models together, measured on an Apple M5 with one thread and every cell read twice a second:

| Measure | Forza | AC Evo |
|---|---|---|
| Time to read one board | 79 ms | 166 ms |
| CPU, share of one core | 16% | 34% |

A Rust test on the same images gave 74 ms and 165 ms, so Rust and Python take the same time: both spend it in ONNX Runtime. The Rust test used about 90 to 100 MB of memory and matched the Python text in 1,291 of 1,320 gap cells; the differences checked were the player's own `--` cell. About half the Mac's speed comes from an Arm-only optimization, so a Windows PC may be slower for each core.

Both models add about 240 MB of memory in the Python test and load in under 0.1 s. Model files add 19 MB to the installer, plus ONNX Runtime. The planned schedule reads names half as often, so it costs less than this. Capture cost and Windows speed are not measured. If AC Evo exceeds A7 on a typical Windows PC, reduce it to one read per second before anything else, and recheck A2.

## Tasks

| ID | Deliverable | Write scope | Needs | Verification |
|---|---|---|---|---|
| B0 | Feasibility check | throwaway code; labelled images in `apps/desktop/src-tauri/tests/fixtures/standings/` | screenshots, Windows PC with both games | results added to this plan |
| B1 | Shared types and settings | `packages/shared/` (new screen standings module, `platform/runtime/display-settings.ts`) | contract approved | typecheck, settings persistence test |
| B2 | Shell capture and OCR | `apps/desktop/src-tauri/` | B0, B1 | Rust tests on fixtures, T2, T5 |
| B3 | Endpoints and validation | `packages/backend-core/live-strategy/screen-standings/` (service), `packages/settings/server/screen-standings-routes.ts`, route registration | B1 | T1 |
| B4 | Trend, engineer and penalties | `gap-trend.ts` and `race-events/` in `packages/live-engineer-core/src/`; `gap-lap-history.ts`, `engineer-queries.ts`, `engineer-session-data.ts` in `packages/backend-core/live-strategy/`; `packages/backend-core/telemetry/live-pipeline.ts` | B1, B3 | T1 |
| B5 | Integration, docs and release note | `UNRELEASED.md`, `docs/`, `user-docs/` | B2, B3, B4, UI plan | T1 to T5 |

B2 and B3 can run in parallel after B1. The main session owns integration and runs all checks.

### B0: feasibility check, stop or go

1. For each game, collect at least 20 full-screen race screenshots: 1080p, 1440p, 4K and ultrawide if available, SDR and HDR, bright and dark tracks, 1- and 2-digit positions, lapped cars, penalties, and gaps over 10 s and 60 s.
2. Record what `IsRaceOn` reports in each game during pause, menus, loading, replay and the results screen.
3. For AC Evo, record the leaderboard in at least three places on screen, and check whether its size, shape or number of rows can also change. Measure how far the box can be off before reads fail. If a driver cannot place it that accurately by hand, add automatic snapping to the board and update the plan first.
4. Confirm the assumptions listed under "Board facts" in the contract. For Forza penalties, record video from the moment one appears until it is served, in both unit settings.
5. Capture each game in borderless and full-screen modes with a throwaway program.
6. Record a 30 s race clip for each game and label it. Compare single reads with voting, and tune the limits in contract rules 8 and 9 on it. Repeated errors, such as a missing apostrophe, are not expected to improve.
7. Run recognition on the labelled images, and time it on a typical Windows PC.

Go if capture works in the default display mode, no wrong gap passes the validation rules, and at least 95% of readable gaps pass. Decide for each game separately. The Forza screenshots must use the time interval, with one set in the distance interval. If a game fails, stop and report before building its part.

**Progress, 2026-12-31:** B0 is open.

- Forza recognition passes the 95% limit on one 1080p video.
- AC Evo gaps just pass it at 720p with PP-OCRv5. Names do not work at 720p, so captures at 1080p or higher are still needed.
- The throwaway Windows capture program is built but has not been run on Windows, so capture, HDR and speed are unproven.
- A web search found no Forza rule against passive screen capture, but no explicit permission either. AC Evo's terms are unchecked.
- The test videos belong to their creators. Do not commit frames from them as fixtures.

### B1: shared types and settings

Add the contract types, with a schema for `ScreenStandingsRead`, and the settings field with its defaults. Existing settings files must load unchanged.

### B2: shell capture and OCR

- New `standings` module beside `radio`. Follow `radio/client.rs` for calling the backend.
- Keep OCR free of Windows APIs, so its fixture tests run on every platform. Only the capture file is Windows-only.
- Poll the config. While `capture` is false, hold no capture session and no loaded model.
- Add a fixture test that compares recognized text, including signs and decimal points, so a runtime or device change cannot silently change results.
- Run a requested test on the snapshot in memory with the same layout and recognition code as live reads.
- One layout per game. Forza: mask the crown before reading the name. AC Evo: read the gap color, find the penalty box by its red color, and set `offLap` from the name color once B0 confirms its meaning.
- Bundle both recognition models and their license notice in the Windows installer. Record the size increase in the pull request.
- Run on a below-normal priority thread. A failure is reported as a status and never stops the shell.

### B3: endpoints and validation

- One function decides the reading gate from the latest packet and settings. The config, reads and status endpoints all use it.
- `validateScreenRead(read, playerPosition)` implements contract rules 1 to 7. The state holder implements rules 8 to 11, including voting and the gap outlier check, and rejects old sequences.
- Follow the package's Effect patterns for errors and the snapshot's expiry.
- Add tests for the malformed text cases E3 and E4. T1 covers the rest.

### B4: trend and engineer

- `GapTrend` picks the screen source only when the schema has no gap source, so AC Evo keeps its own, with the contract's window and limits. Other sources keep their current limits.
- `readRaceField` builds Forza's cars from the screen standings. For AC Evo it adds board cars to the existing on-track cars; the nearest cars keep their telemetry gap and gain a name, position and penalty.
- Add the penalty to the race field, gap answers and session data, and add the penalty callout to the race event detectors in `packages/live-engineer-core/src/race-events/`. Follow the package's existing callout registry, languages and voice pack steps.
- With no accepted read, keep today's answers for both games.
- Add a limitation to answers: gaps are read from the screen, to a tenth of a second.
- Update the source table in `gap-trend-contract.md`.

## Risks

| Risk | Handling |
|---|---|
| A wrong gap is spoken as fact | strict rules and two agreeing reads; B0 stops the project if this is not enough |
| A game update moves the board | the driver chooses the region again; a changed column layout needs a RaceIQ update |
| Capture is blocked or shows a black image | tested in B0 before any product code |
| Anti-cheat or terms of service objections | OS capture only, no injection or input; check the current terms in B0 |
| The model makes the installer larger | 19 MB of models plus ONNX Runtime, measured in B2; only recognition models ship |

## Completion checklist

- [ ] B0 passed and its results are recorded here
- [ ] T1 passes
- [ ] T2 passes
- [ ] T4 passes in both games, in SDR and HDR
- [ ] T5 passes
- [ ] Existing gap trend and engineer tests for the other games pass
