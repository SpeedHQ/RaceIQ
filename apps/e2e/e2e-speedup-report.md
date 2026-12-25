# Local Playwright E2E speed-up report

Scope: local `env -u CI bun run test:e2e` (`bun packages/tooling/run-browser-verification.ts e2e`).
Host: Windows, 32 threads, 63 GB RAM. CI sets `PW_WORKERS` per shard row (planner constant `CI_E2E_WORKERS_PER_SHARD`, 1) and keeps trace `retain-on-failure`.

## Wall-clock timeline

| Stage | Full run |
|---|---|
| Original | 700s |
| Per-worker seeded servers, `fullyParallel`, no game-process monitor in E2E | 452s |
| Local seed cache, concurrent server boot, webgpu project ordering | 327s |
| `fresh-install` / `tunes-unseeded` depend on `seeded-setup` | 314s |
| Traces off locally by default | 280s (test phase 217s, summed test time 1524s) |
| Seed key ignores run output (seed was rebuilt every run, ~28s), build-stamp skip | 271s (test phase 228s, summed 1515s) |
| Per-test surgery on the slowest tests (below) | **194–199s** (test phase 3.2m, summed 1240s) |

## Per-test surgery (full 8-worker runs, before → after)

| Test | Before | After | Cut |
|---|---|---|---|
| sessions pagination `catalogue.spec.ts:85` | 51s | ~6s (run alone) | 26 imports export once, run 4 at a time; cleanup bulk-deletes at once and retries on 409 instead of waiting for 26 splits |
| MoTeC ZIP drop `import.spec.ts:220` | 21s | ~1s | file sent to the page as base64, not a JSON number array |
| LMU keyboard desktop/mobile | 27s / 28s | ~10s / 14s | one `beforeAll` imports both fixtures in parallel and runs the shared API/ZIP checks once |
| OS-E3 desktop/mobile, scroll, OS-E2 | 27s ×2 | 14s | one import per describe (`mode: "default"` keeps it on one worker) |
| [E7] U4, replay picker | 35s ×2 | 32s / 34s | `waitForTimeout(1000)` → WS-frame poll; 250/500 ms polls; session-filtered lap fetch |
| Analyse shared controls `cross-game.spec.ts:9` | 19s | 8s | per-game pages (at most 2 at once) |
| chart-zoom (4 tests) | 43s | 21s | merged into one test with every assertion |
| live channels (5 games) | 89s | ~57s (run alone) | replay interval 50→30 ms (F1), 12→6 ms (others), same 240 packets |
| raw catalog (5 games) | 24s | ~11s | 80 replay packets instead of 240 |
| Compare interactions (5 games) | 48s | ~40s | one reload per game dropped |

Checked and left alone (time is product work or the behaviour under test): IBT preview/commit, [E9] (LMU import ~10s
server-side), spectate-preferences/focus, workspace, mobile, cars, settings.

## CI shard parallelism (2-CPU affinity emulation, seeded projects)

| Shard | Workers | Tests | Wall |
|---|---|---|---|
| 1/7 | 1 | 34 | 234s |
| 1/7 | 2 | 34 | 225s |
| 1/4 | 2 | 57 | 294s |

Two workers on 2 vCPU are CPU-bound: 4% faster per shard, peak memory 2.5 GB. Kept at 1 worker and 7 shards (lowest
wall). Flip `CI_E2E_WORKERS_PER_SHARD` to 2 on runners with 4+ vCPU; shard count then halves.

## What changed

### Parallelism
- Each Playwright worker gets its own seeded server lane (lane 0: 3120/4120/15320, lane n: 3140+n/4140+n/15340+n).
  Default workers `max(2, floor(cpus/4))` = 8 here; `PW_WORKERS` overrides. 12 workers was slower and flakier.
- `fullyParallel: true` on package, seeded-e2e and seeded-imports projects; stateful files opt back into serial
  (`channels.spec.ts`, `raw/catalog.spec.ts` run parallel only when more than one lane exists).
- Recording E2E suites run game packages in parallel (`RACEIQ_E2E_RECORDINGS_CONCURRENCY`).

### Startup
- Seeded snapshot cached in `apps/e2e/test-data-seed-cache/<key>/` (`.complete` marker). Key hashes the same
  inputs as the CI cache, including uncommitted edits, so any seed-input change rebuilds it once.
- `apps/e2e/support/server/start-servers.ts` boots every lane at once and opens one readiness port
  (`PW_SERVERS_READY_PORT`, default 3139) when all answer. Waiting on one URL raced the others (`ECONNREFUSED`).
- `apps/backend/src/runtime/boot.ts` skips `startGameProcessMonitor()` when `RACEIQ_E2E=1`.

### Scheduling
- `lap-replay-webgpu` (long serial project) moved earlier.
- `fresh-install` and `tunes-unseeded` depend on `seeded-setup` (not a data dependency) so their serial
  chains no longer hold workers while seeded dependents wait.

### Tracing
- Local default `trace: off` (`PW_TRACE` overrides; CI stays `retain-on-failure`). Lap-replay summed time 573s → 423s.

### Test content
- Polling assertions moved to unit tests: `opponentCatalogRefetchInterval` (`packages/client-platform/src/hooks/opponents.ts`) and
  `pendingMetadataRefetchInterval` (`packages/client-platform/src/hooks/session-queries.ts`), covered by
  `apps/client/test/unit/polling-intervals.test.ts` (12 cases). E7 (`lmu-opponents.spec.ts:773`) and E9
  (`navigation.spec.ts:155`) keep the state transitions and the "Refresh status" refetch, and drop the
  `waitForTimeout(2_300)` no-request checks, interval timing, hidden/visible toggles and route-exit checks.
- iRacing incident report test (`group-review.spec.ts:196`) uses the seeded Navarra IBT session (the seed already
  imports that exact file through production preview/commit; `import.spec.ts` covers the import path) instead of
  re-importing 57 MB per run.
- `GET /api/iracing/sessions/:id/incidents` caches its report (16 entries) keyed on session row, all lap rows and
  capture file size/mtime/inode. Cold 3.3s → repeat 1ms; the Analyse page asks on every visit.
  Regression test: `rebuilds a repeated report after a lap row changes` in
  `apps/backend/test/integration/routes/iracing-incident-report.test.ts` (14/14 pass).

### Tried and dropped
- GPU flags (`--use-angle=d3d11 --ignore-gpu-blocklist`): faster summed time but 4 failures vs 2.
- Batched imports alone in the pagination test: 39.7s → 36.3s, within noise. The real cost was cleanup waiting for 26 splits (fixed above).
- 12 local workers: test phase 228s → 204s but every test ~24% slower and 4 contention failures.
- Five concurrent game pages in `cross-game.spec.ts:9`: starved the CPU at 8 workers (capped at 2).
- Halving the ERS-band frame loop and the F1 motion sample window: gains within noise, weaker checks; reverted.

## Changed-test timings since the last full run

| Test | Before | After change (run alone) |
|---|---|---|
| iRacing incident report `group-review.spec.ts:196` | 50.6s (full run; 66s with tracing on) | 26.9s (seeded IBT, before report cache) |
| E7 `lmu-opponents.spec.ts:773` | 51.4s (full run) | 24.6s |
| E9 `navigation.spec.ts:155` | 49.8s (full run) | 24.3s |

Before the change, the incident test trace showed IBT commit 25s, preview 5s, and 4 incident-report requests at 3–7s each.
The E2E rerun with the report cache is still pending: the latest attempt stalled after Playwright started; cause not yet found.

## Known failures (not caused by this work)
- webgpu `spectate-transition.spec.ts:7` fm-2023 zoom (`Expected "1"`, received `0.425…`).
- 3 `lmu-dump-shutdown` recording tests (`[LMU Recorder] Saved N frames` missing).
- Intermittent: `cross-game.spec.ts:9` `net::ERR_INSUFFICIENT_RESOURCES`; lap-replay `mobile.spec.ts:5` only when run as a subset.

## Remaining big costs (app-side)
- LMU import: ~10s server-side per opponent capture ([E9], LMU compare tests); opponent indexing ~8s for 15 opponents (replay picker).
- LMU status/list work scales with LMU session count (seeding LMU sessions slowed every LMU request; reverted).
- IBT commit (~7s) plus ~2s per preview; iRacing incidents report ~6s on first request per session.
- Capture split processing (~1s per fm-2023 session).

## Time per project (last full run)

| Project | Tests | Summed time |
|---|---|---|
| seeded-e2e | 100 | 484s |
| lap-replay | 50 | 338s |
| seeded-imports | 23 | 295s |
| sessions-page | 21 | 152s |
| session-analyse | 9 | 64s |
| seeded-routes | 70 | 52s |
| lap-replay-webgpu | 3 | 44s |
| fresh-install | 16 | 26s |
| tracks-catalogue | 6 | 19s |
| tunes | 9 | 16s |
| cars-catalogue | 6 | 15s |
| seeded-setup | 1 | 8s |
| tunes-setup | 1 | 8s |
| tunes-unseeded | 2 | 3s |

## All test times (last full run: 280s wall, 317 tests, slowest first)

Measured before the polling, incident-report and cache changes above.

| # | Time | Project | Test | Title | Result |
|---|---|---|---|---|---|
| 1 | 51.4s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:773` | [E7] U4 drives real opponent index states, visible polling, readiness, and status-only refresh | pass |
| 2 | 50.6s | session-analyse | `packages/session-analyse/test/e2e/group-review.spec.ts:198` | imported iRacing overview shows incident report below detected issues instead of end-of-lap tires | pass |
| 3 | 49.8s | sessions-page | `packages/sessions-page/test/e2e/navigation.spec.ts:155` | [E9] session and lap opening stays blocked through queued, processing, failure, and recovery | pass |
| 4 | 41.1s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-data.spec.ts:67` | iRacing Spectate projects measured geography without native world positions | pass |
| 5 | 36.3s | sessions-page | `packages/sessions-page/test/e2e/catalogue.spec.ts:85` | sessions pagination advances and filtering resets to the first page | pass |
| 6 | 35.3s | seeded-e2e | `tests/seeded/live/channels.spec.ts:15` | F1 2025 live channels and reconnect use committed recording | pass |
| 7 | 31.8s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:1113` | Opponent replay picker applies alternate lap and Sessions restores session scroll | pass |
| 8 | 26.3s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:1279` | LMU opponent comparison — mobile keyboard › supports touch-sized viewport and keyboard selection | pass |
| 9 | 25.7s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:634` | OS-E3 mobile imports real recording and compares an individual opponent lap | pass |
| 10 | 25.2s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:1272` | LMU opponent comparison — desktop keyboard › imports retained history with recording disabled and selects exact lap through shared replay | pass |
| 11 | 24.1s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:629` | OS-E3 imports real recording and compares an individual opponent lap | pass |
| 12 | 22.1s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:214` | Replay remembers the scenery switch wherever available | pass |
| 13 | 20.6s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:143` | Replay model modes preserve wheels and racing-line overlays follow seeded availability | pass |
| 14 | 19.9s | lap-replay-webgpu | `packages/lap-replay/test/e2e/compare/spectate-transition.spec.ts:7` | fm-2023 zooms smoothly between stable zoom states and keeps badges independent | FAIL |
| 15 | 19.0s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:639` | OS-E4 renders native 200 ms opponent cadence and preserves real source gaps | pass |
| 16 | 18.2s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:476` | F1 Spectate displays recorded string enum modes and keeps locked B motion registered | pass |
| 17 | 17.9s | sessions-page | `packages/sessions-page/test/e2e/import.spec.ts:125` | session importer previews and confirms a dropped original IBT with selected ownership | pass |
| 18 | 17.0s | lap-replay | `packages/lap-replay/test/e2e/analyse/workspace.spec.ts:234` | Replay and Spectate resize the right panel section and neighboring panels at 1600px | pass |
| 19 | 17.0s | lap-replay-webgpu | `packages/lap-replay/test/e2e/compare/spectate-transition.spec.ts:7` | f1-2025 zooms smoothly between stable zoom states and keeps badges independent | pass |
| 20 | 16.8s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:74` | LMU Replay and Spectate color recorded energy on separate native scales | pass |
| 21 | 16.4s | seeded-e2e | `tests/seeded/compare/chart-zoom.spec.ts:132` | Compare chart double-click steps back one zoom level | pass |
| 22 | 16.3s | seeded-imports | `packages/game-lmu/test/e2e/browser/settings/lmu-opponent-removal.spec.ts:55` | LMU opponent removal previews without mutation, confirms whole-session removal, preserves player laps | pass |
| 23 | 15.6s | sessions-page | `packages/sessions-page/test/e2e/import.spec.ts:220` | session importer sends a dropped MoTeC ZIP directly to configuration | pass |
| 24 | 15.5s | seeded-e2e | `tests/seeded/live/channels.spec.ts:15` | iRacing live channels and reconnect use committed recording | pass |
| 25 | 15.0s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:737` | E10 renders only bounded estimated connectors in imported controlled replay | pass |
| 26 | 15.0s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-focus.spec.ts:14` | f1-2025 focus colors both surfaces without changing replay | pass |
| 27 | 14.9s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:9` | Analyse shared controls work across seeded game recordings | pass |
| 28 | 14.1s | seeded-e2e | `tests/seeded/live/channels.spec.ts:15` | Assetto Corsa Competizione live channels and reconnect use committed recording | pass |
| 29 | 14.0s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-focus.spec.ts:224` | f1-2025 Fuel tab shows stable ERS mode bands only when channel exists | pass |
| 30 | 14.0s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate.spec.ts:32` | Assetto Corsa Competizione Spectate uses recorded replay and keeps controls/layout coherent | pass |
| 31 | 13.8s | seeded-e2e | `tests/seeded/live/channels.spec.ts:15` | Assetto Corsa EVO live channels and reconnect use committed recording | pass |
| 32 | 12.9s | seeded-e2e | `tests/seeded/compare/interactions.spec.ts:11` | F1 2025 Compare renders distinct seeded traces and synchronized controls | pass |
| 33 | 12.7s | seeded-e2e | `tests/seeded/live/channels.spec.ts:15` | Forza Motorsport 2023 live channels and reconnect use committed recording | pass |
| 34 | 12.4s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-focus.spec.ts:14` | fm-2023 focus colors both surfaces without changing replay | pass |
| 35 | 12.4s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate.spec.ts:32` | Forza Motorsport 2023 Spectate uses recorded replay and keeps controls/layout coherent | pass |
| 36 | 11.7s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:1025` | OS-E4 lists only comparable opponent laps and retains timing-only drivers | pass |
| 37 | 11.3s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:549` | 3D toggle preferences persist across reloads and Replay/Spectate navigation | pass |
| 38 | 10.4s | seeded-e2e | `tests/seeded/compare/channels.spec.ts:59` | Spectate keeps time delta visible across categories and channel scrolling | pass |
| 39 | 10.0s | lap-replay | `packages/lap-replay/test/e2e/analyse/workspace.spec.ts:525` | AMS2 reduced-rate Polo replay keeps the car and telemetry visible between recorded frames | pass |
| 40 | 10.0s | seeded-e2e | `tests/seeded/compare/chart-zoom.spec.ts:115` | Compare chart supports consecutive narrower zooms | pass |
| 41 | 9.9s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:6` | Spectate panel headers stay aligned and remember opened panels | pass |
| 42 | 9.8s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:317` | F1 replay renders installed circuit scenery in a worker or keeps the recorded replay when unavailable | pass |
| 43 | 9.7s | seeded-e2e | `tests/seeded/compare/interactions.spec.ts:11` | iRacing Compare renders distinct seeded traces and synchronized controls | pass |
| 44 | 9.6s | cars-catalogue | `packages/cars-catalogue/test/e2e/cars.spec.ts:15` | Forza Motorsport 2023 cars expose explicit catalog interactions | pass |
| 45 | 9.5s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:401` | Replay starts selected scenery before lap telemetry finishes | pass |
| 46 | 8.5s | seeded-e2e | `tests/seeded/raw/catalog.spec.ts:86` | Assetto Corsa Competizione raw telemetry presents catalog metadata | pass |
| 47 | 8.4s | seeded-e2e | `tests/seeded/settings/accessible-sections.spec.ts:5` | settings sections expose accessible controls and state changes | pass |
| 48 | 8.3s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:164` | Spectate remembers vertical toolbar toggles across view changes and reloads | pass |
| 49 | 8.1s | lap-replay | `packages/lap-replay/test/e2e/analyse/mobile.spec.ts:5` | Replay keeps mobile controls and compact dashboard usable for f1-2025 | pass |
| 50 | 8.1s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-focus.spec.ts:274` | AC EVO Replay and Spectate use KERS charge from the native capture, including zero | pass |
| 51 | 8.0s | seeded-setup | `tests/setup/seeded-startup.spec.ts:6` | finish startup LMU opponent indexing before seeded specs | pass |
| 52 | 8.0s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:644` | AMS2 Spectate renders animated suspension for both cars | pass |
| 53 | 7.9s | seeded-e2e | `tests/seeded/compare/chart-zoom.spec.ts:163` | Compare chart click preserves the visible zoom range | pass |
| 54 | 7.8s | tunes-setup | `tests/setup/seeded-startup.spec.ts:6` | finish startup LMU opponent indexing before seeded specs | pass |
| 55 | 7.8s | seeded-e2e | `tests/seeded/settings/ai.spec.ts:108` | OpenAI analysis and chat reasoning levels persist independently | pass |
| 56 | 7.6s | seeded-e2e | `tests/seeded/compare/chart-zoom.spec.ts:175` | Compare zoom keeps hover markers aligned with zoomed chart | pass |
| 57 | 7.3s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:101` | Replay cycles tire trail modes and remembers full-lap trails | pass |
| 58 | 7.2s | seeded-e2e | `tests/seeded/compare/interactions.spec.ts:11` | Assetto Corsa EVO Compare renders distinct seeded traces and synchronized controls | pass |
| 59 | 7.0s | seeded-e2e | `tests/seeded/compare/interactions.spec.ts:11` | Assetto Corsa Competizione Compare renders distinct seeded traces and synchronized controls | pass |
| 60 | 6.9s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:1239` | OS-E4 disables comparison when native opponent channels have no comparable data | pass |
| 61 | 6.9s | lap-replay-webgpu | `packages/lap-replay/test/e2e/compare/spectate-native-camera.spec.ts:4` | F1 Spectate camera follows playback without catch-up rubberbanding at close zoom | pass |
| 62 | 6.7s | seeded-e2e | `tests/seeded/analyse/telemetry.spec.ts:67` | F1 2025 Analyse renders changing values over one seeded lap | pass |
| 63 | 6.7s | seeded-e2e | `tests/seeded/driver/profile.spec.ts:28` | iRacing Driver profile matches deterministic API state | pass |
| 64 | 6.3s | seeded-e2e | `tests/seeded/compare/interactions.spec.ts:11` | Forza Motorsport 2023 Compare renders distinct seeded traces and synchronized controls | pass |
| 65 | 6.2s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:254` | Compare toolbar controls telemetry and AI across both views | pass |
| 66 | 6.0s | lap-replay | `packages/lap-replay/test/e2e/analyse/workspace.spec.ts:13` | Replay workspace panels preserve playback and insight seeks at 1440px | pass |
| 67 | 6.0s | seeded-e2e | `tests/seeded/compare/ai-panel-design.spec.ts:7` | Focus View AI panel shares Spectate header controls and panel styling | pass |
| 68 | 6.0s | seeded-e2e | `tests/seeded/experiments/f1-lifecycle.spec.ts:7` | F1 experiment creates, switches focus, imports laps, uses history, and archives | pass |
| 69 | 5.9s | tracks-catalogue | `packages/tracks-catalogue/test/e2e/tracks.spec.ts:74` | F1 2025 tracks support search, sorting, map, and capability routes | pass |
| 70 | 5.9s | seeded-e2e | `tests/seeded/dash/replay.spec.ts:23` | dash/fm-2023 replay binds combo-1 values and combo-2 track flow | pass |
| 71 | 5.7s | seeded-e2e | `tests/seeded/landing/landing.spec.ts:53` | F1 2025 dashboard recap navigates to session laps | pass |
| 72 | 5.6s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:401` | Spectate starts selected scenery before lap telemetry finishes | pass |
| 73 | 5.5s | sessions-page | `packages/sessions-page/test/e2e/classification-migration.spec.ts:66` | migration dialogs keep priority, report limited results, and repair through feature Retry | pass |
| 74 | 5.4s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:465` | Replay requests no installed scenery when scenery was not selected | pass |
| 75 | 5.3s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts:60` | Spectate toggles paired tire trails and seeks recorded sector splits | pass |
| 76 | 5.3s | seeded-e2e | `tests/seeded/raw/catalog.spec.ts:86` | F1 2025 raw telemetry presents catalog metadata | pass |
| 77 | 5.2s | seeded-e2e | `tests/seeded/landing/landing.spec.ts:53` | iRacing dashboard recap navigates to session laps | pass |
| 78 | 5.1s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:621` | 3D toggle preferences recover from invalid stored modes | pass |
| 79 | 5.1s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:72` | Replay shows line similarity only with a track racing line | pass |
| 80 | 5.0s | lap-replay | `packages/lap-replay/test/e2e/analyse/mobile.spec.ts:5` | Replay keeps mobile controls and compact dashboard usable for fm-2023 | pass |
| 81 | 5.0s | lap-replay | `packages/lap-replay/test/e2e/compare/f1-car.spec.ts:9` | F1 replay keeps virtual wheels with unavailable car | pass |
| 82 | 4.9s | seeded-e2e | `tests/seeded/compare/channels.spec.ts:7` | compare exposes recorded telemetry categories with per-wheel A/B charts | pass |
| 83 | 4.8s | lap-replay | `packages/lap-replay/test/e2e/analyse/workspace.spec.ts:13` | Replay workspace panels preserve playback and insight seeks at 390px | pass |
| 84 | 4.8s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-insights.spec.ts:12` | Spectate Insights switches A/B and seeks native events at 1440px | pass |
| 85 | 4.8s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-insights.spec.ts:12` | Spectate Insights switches A/B and seeks native events at 390px | pass |
| 86 | 4.6s | seeded-e2e | `tests/seeded/raw/catalog.spec.ts:86` | Assetto Corsa EVO raw telemetry presents catalog metadata | pass |
| 87 | 4.6s | seeded-e2e | `tests/seeded/setups/deletion.spec.ts:53` | ac-evo: linked deletion lists sessions and laps, cancels safely, then unlinks without deleting recordings | pass |
| 88 | 4.4s | lap-replay | `packages/lap-replay/test/e2e/analyse/panel-stack.spec.ts:23` | Spectate tabs stack above and below panels to share a column | pass |
| 89 | 4.2s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:93` | Spectate Data switches one recorded lap at a time and follows seeks | pass |
| 90 | 4.1s | seeded-e2e | `tests/seeded/raw/catalog.spec.ts:86` | iRacing raw telemetry presents catalog metadata | pass |
| 91 | 4.1s | seeded-e2e | `tests/seeded/settings/game-installs.spec.ts:9` | Game settings detect installs, validate and persist a folder, and keep paths local | pass |
| 92 | 4.1s | seeded-e2e | `tests/seeded/setups/deletion.spec.ts:53` | fm-2023: linked deletion lists sessions and laps, cancels safely, then unlinks without deleting recordings | pass |
| 93 | 4.0s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:257` | fresh install › dashboard passwords support login, logout, change, disable and authenticated WebSockets | pass |
| 94 | 4.0s | seeded-imports | `tests/seeded/analyse/core-flow.spec.ts:9` | Analyse supports selection, playback, and notes | pass |
| 95 | 4.0s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts:96` | Spectate bottom balance follows both cars through playback and seeks | pass |
| 96 | 4.0s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:44` | Compare ignores a stale URL lap before selecting another F1 lap | pass |
| 97 | 3.9s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:55` | fresh install › user steps through wizard and lands on home page | pass |
| 98 | 3.9s | tracks-catalogue | `packages/tracks-catalogue/test/e2e/tracks.spec.ts:74` | Assetto Corsa EVO tracks support search, sorting, map, and capability routes | pass |
| 99 | 3.9s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-data.spec.ts:6` | ACC Spectate preserves recorded gaps and recovers beyond them | pass |
| 100 | 3.9s | seeded-e2e | `tests/seeded/compare/channels.spec.ts:45` | Spectate precedes Focus View and Home/End follow visual order | pass |
| 101 | 3.9s | seeded-e2e | `tests/seeded/raw/catalog.spec.ts:86` | Forza Motorsport 2023 raw telemetry presents catalog metadata | pass |
| 102 | 3.8s | lap-replay | `packages/lap-replay/test/e2e/analyse/tab-order.spec.ts:10` | Replay tabs retain drag order and open state at 1440px | pass |
| 103 | 3.8s | lap-replay | `packages/lap-replay/test/e2e/analyse/tab-order.spec.ts:10` | Spectate tabs retain drag order and open state at 1440px | pass |
| 104 | 3.8s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts:166` | Spectate forwards native gestures and device pixel ratio changes | pass |
| 105 | 3.7s | tunes | `tests/tunes/ac-evo.spec.ts:16` | AC EVO tunes › create setup, preserve values through edit, duplicate, delete | pass |
| 106 | 3.7s | seeded-e2e | `tests/seeded/analyse/outdated-report.spec.ts:121` | outdated report shows a notice and Regenerate replaces it with a current report | pass |
| 107 | 3.6s | seeded-imports | `tests/seeded/settings/storage.spec.ts:5` | storage renders true-empty and recovers from controlled API error | pass |
| 108 | 3.6s | seeded-e2e | `tests/seeded/analyse/telemetry.spec.ts:67` | iRacing Analyse renders changing values over one seeded lap | pass |
| 109 | 3.5s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:1064` | Recorded opponents scroll inside the session child table without a player-lap picker | pass |
| 110 | 3.5s | sessions-page | `packages/sessions-page/test/e2e/import.spec.ts:24` | session importer handles dropped files, sidecars and busy states through production detection | pass |
| 111 | 3.4s | seeded-imports | `packages/game-lmu/test/e2e/browser/compare/lmu-opponents.spec.ts:1194` | OS-E2 preserves all 15 recorded opponents as individual session records | pass |
| 112 | 3.4s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:241` | F1 scene venue API rejects foreign origins and serves bounded, well-formed scenery | pass |
| 113 | 3.3s | seeded-e2e | `tests/seeded/chats/disposable-lifecycle.spec.ts:6` | disposable Analyse and tune threads delete through production persistence | pass |
| 114 | 3.1s | seeded-imports | `packages/game-lmu/test/e2e/browser/settings/lmu-recording-policy.spec.ts:21` | LMU opponent recording defaults on and persists keyboard changes on desktop and mobile | pass |
| 115 | 3.1s | tracks-catalogue | `packages/tracks-catalogue/test/e2e/tracks.spec.ts:74` | iRacing tracks support search, sorting, map, and capability routes | pass |
| 116 | 3.1s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-cache.spec.ts:5` | Spectate defaults and shares aligned work across view switches | pass |
| 117 | 3.0s | session-analyse | `packages/session-analyse/test/e2e/group-review.spec.ts:273` | Session Analyse selection cancel, apply and reload preserve primary lap | pass |
| 118 | 3.0s | seeded-e2e | `tests/seeded/analyse/states.spec.ts:7` | Analyse exposes loading and parse-error states | pass |
| 119 | 3.0s | seeded-e2e | `tests/seeded/experiments/disposable-lifecycle.spec.ts:19` | Assetto Corsa EVO experiment lifecycle persists and recovers disposable state | pass |
| 120 | 2.9s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-cache.spec.ts:5` | Spectate defaults and shares semantic work across view switches | pass |
| 121 | 2.9s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts:359` | Spectate categories filter channels and browser remembers the selected time window | pass |
| 122 | 2.9s | seeded-e2e | `tests/seeded/compare/base-flow.spec.ts:66` | Compare complete seeded flow (FM23) preserves identity/order, renders traces/deltas, and persists layout state | pass |
| 123 | 2.9s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:7` | F1 2025 compare supports seeded pair when available | pass |
| 124 | 2.9s | seeded-e2e | `tests/seeded/experiments/disposable-lifecycle.spec.ts:19` | Assetto Corsa Competizione experiment lifecycle persists and recovers disposable state | pass |
| 125 | 2.9s | seeded-e2e | `tests/seeded/landing/landing.spec.ts:108` | landing presents empty state when game has no recorded sessions | pass |
| 126 | 2.8s | lap-replay | `packages/lap-replay/test/e2e/analyse/tab-order.spec.ts:10` | Replay tabs retain drag order and open state at 390px | pass |
| 127 | 2.8s | lap-replay | `packages/lap-replay/test/e2e/analyse/tab-order.spec.ts:10` | Spectate tabs retain drag order and open state at 390px | pass |
| 128 | 2.7s | lap-replay | `packages/lap-replay/test/e2e/analyse/spectate-cold-frame.spec.ts:19` | recording frame request waits for initialization and renders requested frame | pass |
| 129 | 2.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — chats (/acc/chats) | pass |
| 130 | 2.7s | seeded-e2e | `tests/seeded/analyse/outdated-report.spec.ts:153` | failed regeneration keeps the outdated report and notice | pass |
| 131 | 2.6s | tracks-catalogue | `packages/tracks-catalogue/test/e2e/tracks.spec.ts:167` | track lap deletion uses imported disposable data and cleans imported session | pass |
| 132 | 2.6s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-data.spec.ts:244` | FM Spectate paints between page playback publications | pass |
| 133 | 2.6s | sessions-page | `packages/sessions-page/test/e2e/import.spec.ts:183` | session lap context action rechecks disposable imported lap | pass |
| 134 | 2.6s | seeded-e2e | `tests/seeded/analyse/telemetry.spec.ts:67` | Assetto Corsa Competizione Analyse renders changing values over one seeded lap | pass |
| 135 | 2.5s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:44` | F1 MoTeC import searches team cars and tracks without a setup picker | pass |
| 136 | 2.5s | seeded-e2e | `tests/seeded/driver/profile.spec.ts:28` | F1 2025 Driver profile matches deterministic API state | pass |
| 137 | 2.4s | tunes | `tests/tunes/fm23.spec.ts:84` | Forza Motorsport tunes › browser filters, pagination, clone, and refresh preserve persisted tune state | pass |
| 138 | 2.4s | sessions-page | `packages/sessions-page/test/e2e/catalogue.spec.ts:6` | sessions filter, analysis, notes, export, and deletion confirmation preserve seeded data | pass |
| 139 | 2.4s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — setups (/f125/setups) | pass |
| 140 | 2.4s | seeded-e2e | `tests/seeded/chats/list-states.spec.ts:24` | Chats shows loading and error states from production list route | pass |
| 141 | 2.4s | seeded-e2e | `tests/seeded/landing/landing.spec.ts:124` | landing recovers after dashboard API error | pass |
| 142 | 2.3s | tracks-catalogue | `packages/tracks-catalogue/test/e2e/tracks.spec.ts:74` | Forza Motorsport 2023 tracks support search, sorting, map, and capability routes | pass |
| 143 | 2.3s | seeded-e2e | `tests/seeded/analyse/telemetry.spec.ts:67` | Assetto Corsa EVO Analyse renders changing values over one seeded lap | pass |
| 144 | 2.3s | seeded-e2e | `tests/seeded/dash/catalogue.spec.ts:80` | dashboard catalogue links select each combination and survive reload | pass |
| 145 | 2.3s | seeded-e2e | `tests/seeded/dash/live-mode.spec.ts:5` | shared live routes resolve without game-specific URL prefixes | pass |
| 146 | 2.3s | seeded-e2e | `tests/seeded/driver/error-state.spec.ts:5` | Driver profile presents deterministic API error state | pass |
| 147 | 2.3s | seeded-e2e | `tests/seeded/setups/catalogue.spec.ts:88` | ACC setup catalogue supports filters and pagination and classifies provider rows read-only | pass |
| 148 | 2.2s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:368` | fresh install › dashboard sharing shows active LAN links and copies them without credentials | pass |
| 149 | 2.2s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:451` | setup wizard applies native recording-folder choices immediately and safely | pass |
| 150 | 2.2s | lap-replay | `packages/lap-replay/test/e2e/analyse/spectate-cold-frame.spec.ts:56` | recording frame request rejects when scene unmounts before initialization | pass |
| 151 | 2.2s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-data.spec.ts:187` | FM Spectate segment seeking retargets and pauses | pass |
| 152 | 2.2s | sessions-page | `packages/sessions-page/test/e2e/cleanup.spec.ts:25` | confirmed cleanup removes disposable capture while preserving session and laps | pass |
| 153 | 2.2s | sessions-page | `packages/sessions-page/test/e2e/network-state.spec.ts:6` | sessions loading and API error states remain visible | pass |
| 154 | 2.2s | session-analyse | `packages/session-analyse/test/e2e/group-review.spec.ts:30` | Analyse session review reuses base telemetry for acc | pass |
| 155 | 2.2s | seeded-e2e | `tests/seeded/dash/catalogue.spec.ts:8` | dashboard catalogue selects detected interfaces but shares only active listeners | pass |
| 156 | 2.1s | seeded-e2e | `tests/seeded/chats/list-states.spec.ts:6` | Chats route covers every seeded game and true empty state | pass |
| 157 | 2.1s | seeded-e2e | `tests/seeded/chats/saved-workspace.spec.ts:5` | saved Analyse and Compare chats open their AI workspaces without a provider | pass |
| 158 | 2.1s | seeded-e2e | `tests/seeded/dev-tools/ac-evo.spec.ts:6` | developer AC Evo raw inspector decodes replay telemetry values | pass |
| 159 | 2.1s | seeded-e2e | `tests/seeded/landing/landing.spec.ts:53` | Assetto Corsa Competizione dashboard recap navigates to session laps | pass |
| 160 | 2.0s | sessions-page | `packages/sessions-page/test/e2e/cleanup.spec.ts:105` | favorited session protects capture in real cleanup | pass |
| 161 | 2.0s | sessions-page | `packages/sessions-page/test/e2e/cleanup.spec.ts:105` | favorited lap protects capture in real cleanup | pass |
| 162 | 2.0s | session-analyse | `packages/session-analyse/test/e2e/group-review.spec.ts:98` | Analyse lap header returns to session review for acc | pass |
| 163 | 2.0s | session-analyse | `packages/session-analyse/test/e2e/group-review.spec.ts:320` | Session Analyse rejects malformed selections and reports missing sessions | pass |
| 164 | 1.9s | tunes | `tests/tunes/acc.spec.ts:16` | ACC tunes › create setup with tyre values, duplicate, delete | pass |
| 165 | 1.9s | tunes | `tests/tunes/experiments.spec.ts:126` | Setup Engineer experiments › streams Race engineer reply before completion without reload | pass |
| 166 | 1.9s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts:144` | FM Spectate scene loads with its controls | pass |
| 167 | 1.9s | sessions-page | `packages/sessions-page/test/e2e/lifecycle.spec.ts:6` | successful session deletion removes only disposable API-created record | pass |
| 168 | 1.9s | seeded-e2e | `tests/seeded/analyse/telemetry.spec.ts:67` | Forza Motorsport 2023 Analyse renders changing values over one seeded lap | pass |
| 169 | 1.9s | seeded-e2e | `tests/seeded/driver/profile.spec.ts:28` | Assetto Corsa EVO Driver profile matches deterministic API state | pass |
| 170 | 1.8s | tunes | `tests/tunes/fm23.spec.ts:31` | Forza Motorsport tunes › create, duplicate, and delete a tune via the API + list UI | pass |
| 171 | 1.8s | session-analyse | `packages/session-analyse/test/e2e/group-review.spec.ts:98` | Analyse lap header returns to session review for ac-evo | pass |
| 172 | 1.8s | session-analyse | `packages/session-analyse/test/e2e/group-review.spec.ts:138` | Analyse session review excludes invalid defaults but preserves explicit ac-evo inspection | pass |
| 173 | 1.7s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:164` | fresh install › replaying the wizard keeps the default recording folder | pass |
| 174 | 1.7s | tunes | `tests/tunes/fm23.spec.ts:160` | Forza Motorsport tunes › browser edit, JSON import, and required-name validation persist state | pass |
| 175 | 1.7s | seeded-imports | `tests/seeded/dev-tools/server-import.spec.ts:23` | developer dump import runs production pipeline and cleans imported state | pass |
| 176 | 1.7s | lap-replay | `packages/lap-replay/test/e2e/compare/evo-car.spec.ts:8` | AC EVO replay keeps virtual wheels with unavailable car | pass |
| 177 | 1.7s | seeded-e2e | `tests/seeded/experiments/disposable-lifecycle.spec.ts:19` | F1 2025 experiment lifecycle persists and recovers disposable state | pass |
| 178 | 1.6s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:210` | fresh install › sidebar navigation selects games and persists collapse | pass |
| 179 | 1.6s | fresh-install | `tests/fresh-install/onboarding-migration-recovery.spec.ts:109` | onboarding recording-layout recovery › pending recordings require organization before onboarding can continue | pass |
| 180 | 1.6s | seeded-e2e | `tests/seeded/compare/base-flow.spec.ts:12` | Compare restores bookmarked cursor on cached SPA navigation and resets it on lap selection | pass |
| 181 | 1.6s | seeded-e2e | `tests/seeded/settings/persistence.spec.ts:5` | settings persist through reload and can be restored | pass |
| 182 | 1.5s | tunes-unseeded | `tests/tunes/ac-evo.spec.ts:71` | AC EVO tunes › import page renders empty state when Documents folder absent | pass |
| 183 | 1.5s | cars-catalogue | `packages/cars-catalogue/test/e2e/cars.spec.ts:15` | F1 2025 cars expose explicit catalog interactions | pass |
| 184 | 1.5s | lap-replay | `packages/lap-replay/test/e2e/analyse/workspace.spec.ts:451` | Replay arrow shortcuts step native frames without stealing control keys | pass |
| 185 | 1.5s | lap-replay | `packages/lap-replay/test/e2e/analyse/workspace.spec.ts:418` | Replay API preserves real recording, insight and error responses | pass |
| 186 | 1.5s | lap-replay | `packages/lap-replay/test/e2e/analyse/workspace.spec.ts:495` | Replay segment timings retain position-based fallback without native distance | pass |
| 187 | 1.5s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-focus.spec.ts:224` | fm-2023 Fuel tab shows stable ERS mode bands only when channel exists | pass |
| 188 | 1.5s | seeded-e2e | `tests/seeded/settings/ai.spec.ts:5` | OpenAI-compatible can be selected for every AI feature without a stored key | pass |
| 189 | 1.5s | seeded-e2e | `tests/seeded/settings/ai.spec.ts:32` | AI settings classify empty models and recover from controlled API error | pass |
| 190 | 1.5s | seeded-e2e | `tests/seeded/setups/deletion.spec.ts:116` | fm-2023: unlinked setup still requires confirmation | pass |
| 191 | 1.4s | tunes-unseeded | `tests/tunes/acc.spec.ts:60` | ACC tunes › import page renders empty state when Documents folder absent | pass |
| 192 | 1.4s | tunes | `tests/tunes/experiments.spec.ts:5` | Setup Engineer experiments › shows setup-seeded v1 immediately after session creation | pass |
| 193 | 1.4s | fresh-install | `tests/fresh-install/onboarding-migration-recovery.spec.ts:97` | onboarding recording-layout recovery › reload at Welcome exposes same-destination retry and blocks navigation until complete | pass |
| 194 | 1.4s | cars-catalogue | `packages/cars-catalogue/test/e2e/cars.spec.ts:15` | Assetto Corsa Competizione cars expose explicit catalog interactions | pass |
| 195 | 1.4s | lap-replay | `packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts:19` | Space controls Spectate playback instead of focused buttons | pass |
| 196 | 1.4s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — compare (/iracing/compare) | pass |
| 197 | 1.4s | seeded-e2e | `tests/seeded/chats/streamed-setup.spec.ts:6` | Setup chat submits a prompt and renders a streamed response | pass |
| 198 | 1.4s | seeded-e2e | `tests/seeded/driver/profile.spec.ts:28` | Forza Motorsport 2023 Driver profile matches deterministic API state | pass |
| 199 | 1.4s | seeded-e2e | `tests/seeded/setups/deletion.spec.ts:116` | ac-evo: unlinked setup still requires confirmation | pass |
| 200 | 1.4s | seeded-e2e | `tests/seeded/setups/deletion.spec.ts:133` | setup deletion cannot proceed while usage is unknown or failed | pass |
| 201 | 1.3s | fresh-install | `tests/fresh-install/onboarding-migration-recovery.spec.ts:139` | onboarding recording-layout recovery › Storage step exposes same-destination retry | pass |
| 202 | 1.3s | tracks-catalogue | `packages/tracks-catalogue/test/e2e/tracks.spec.ts:21` | track lap actions refresh after capture readiness without navigation | pass |
| 203 | 1.3s | seeded-e2e | `tests/seeded/analyse/cross-game.spec.ts:21` | Session MoTeC import locks current game selection | pass |
| 204 | 1.3s | seeded-e2e | `tests/seeded/dev-tools/viewer-state.spec.ts:6` | developer recording viewer loads source packets and scrubs values | pass |
| 205 | 1.3s | seeded-e2e | `tests/seeded/landing/landing.spec.ts:8` | global landing cards, period filters, and recent sessions navigate | pass |
| 206 | 1.3s | seeded-e2e | `tests/seeded/setups/catalogue.spec.ts:65` | F1 2025 setup catalogue supports filters and pagination without unsupported CRUD controls | pass |
| 207 | 1.2s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:191` | fresh install › fm23 tracks page lists tracks | pass |
| 208 | 1.2s | seeded-imports | `tests/seeded/settings/storage.spec.ts:57` | compression conflict is announced and can be retried | pass |
| 209 | 1.2s | sessions-page | `packages/sessions-page/test/e2e/cleanup.spec.ts:149` | selected-session cleanup previews protection and waits for confirmation | pass |
| 210 | 1.2s | sessions-page | `packages/sessions-page/test/e2e/navigation.spec.ts:93` | replaying an available seeded lap opens analysis and AI panel | pass |
| 211 | 1.2s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — cars (/fm23/cars) | pass |
| 212 | 1.2s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:7` | Assetto Corsa Competizione compare supports seeded pair when available | pass |
| 213 | 1.2s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:7` | Assetto Corsa EVO compare supports seeded pair when available | pass |
| 214 | 1.2s | seeded-e2e | `tests/seeded/setups/deletion.spec.ts:164` | failed setup deletion remains visible and can be retried without losing setup | pass |
| 215 | 1.1s | seeded-imports | `packages/game-lmu/test/e2e/browser/settings/lmu-recording-policy.spec.ts:70` | LMU opponent recording restores the saved preference after a save failure | pass |
| 216 | 1.1s | seeded-imports | `tests/seeded/settings/storage.spec.ts:105` | storage and cache totals refresh while settings stay open | pass |
| 217 | 1.1s | cars-catalogue | `packages/cars-catalogue/test/e2e/cars.spec.ts:15` | iRacing cars expose explicit catalog interactions | pass |
| 218 | 1.1s | sessions-page | `packages/sessions-page/test/e2e/cleanup.spec.ts:202` | missing capture can be cleaned when no file bytes remain | pass |
| 219 | 1.1s | sessions-page | `packages/sessions-page/test/e2e/navigation.spec.ts:61` | sessions sort laps and compare selected seeded laps | pass |
| 220 | 1.1s | sessions-page | `packages/sessions-page/test/e2e/reprocessing.spec.ts:66` | Retry completes successfully and clears the stale-session action | pass |
| 221 | 1.1s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:7` | iRacing compare supports seeded pair when available | pass |
| 222 | 1.1s | seeded-e2e | `tests/seeded/driver/profile.spec.ts:28` | Assetto Corsa Competizione Driver profile matches deterministic API state | pass |
| 223 | 1.1s | seeded-e2e | `tests/seeded/landing/landing.spec.ts:53` | Assetto Corsa EVO dashboard recap navigates to session laps | pass |
| 224 | 1.1s | seeded-e2e | `tests/seeded/raw/ac-evo.spec.ts:5` | Assetto Corsa EVO raw exposes parsed, fields, verify, hex, and data tabs | pass |
| 225 | 1.0s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:191` | fresh install › acc tracks page lists tracks | pass |
| 226 | 1.0s | seeded-e2e | `tests/seeded/landing/landing.spec.ts:53` | Forza Motorsport 2023 dashboard recap navigates to session laps | pass |
| 227 | 1.0s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — track info (/acc/tracks/2/info) | pass |
| 228 | 1.0s | fresh-install | `tests/fresh-install/onboarding-migration-recovery.spec.ts:159` | onboarding recording-layout recovery › recording folder path copy falls back when Clipboard API is absent or rejected | pass |
| 229 | 0.9s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:191` | fresh install › f125 tracks page lists tracks | pass |
| 230 | 0.9s | seeded-imports | `tests/seeded/dev-tools/server-import.spec.ts:8` | developer disconnect control closes only isolated browser clients | pass |
| 231 | 0.9s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — sessions (/ac-evo/sessions) | pass |
| 232 | 0.9s | sessions-page | `packages/sessions-page/test/e2e/reprocessing.spec.ts:34` | failed reprocessing exposes Retry and supports keyboard dismissal | pass |
| 233 | 0.9s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — track laps (/acc/tracks/2/laps) | pass |
| 234 | 0.9s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — tracks (/acc/tracks) | pass |
| 235 | 0.9s | seeded-e2e | `tests/seeded/dev-tools/viewer-state.spec.ts:46` | developer state pause and resume controls update state view | pass |
| 236 | 0.8s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — sessions (/acc/sessions) | pass |
| 237 | 0.8s | tunes | `tests/tunes/experiments.spec.ts:54` | Setup Engineer experiments › creates v1 for a new AC Evo setup experiment | pass |
| 238 | 0.8s | sessions-page | `packages/sessions-page/test/e2e/catalogue.spec.ts:70` | sessions recorded and imported tabs expose true-empty state | pass |
| 239 | 0.8s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — cars (/acc/cars) | pass |
| 240 | 0.8s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — landing (/ac-evo) | pass |
| 241 | 0.8s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — track laps (/ac-evo/tracks/%5B%22Brands%20Hatch%22%2C%22GP%22%5D/laps) | pass |
| 242 | 0.8s | sessions-page | `packages/sessions-page/test/e2e/reprocessing.spec.ts:102` | an in-flight request can be dismissed without exposing a duplicate action | pass |
| 243 | 0.8s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — landing (/iracing) | pass |
| 244 | 0.8s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — track info (/ac-evo/tracks/%5B%22Brands%20Hatch%22%2C%22GP%22%5D/info) | pass |
| 245 | 0.8s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:246` | fresh install › dash catalogue lists dashboards | pass |
| 246 | 0.8s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — cars (/ac-evo/cars) | pass |
| 247 | 0.8s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:7` | Forza Motorsport 2023 compare supports seeded pair when available | pass |
| 248 | 0.8s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — experiments (/acc/experiments) | pass |
| 249 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — landing (/acc) | pass |
| 250 | 0.7s | fresh-install | `tests/fresh-install/fresh-install.spec.ts:191` | fresh install › ac-evo tracks page lists tracks | pass |
| 251 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — tracks (/iracing/tracks) | pass |
| 252 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — setups (/acc/setups) | pass |
| 253 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — landing (/fm23) | pass |
| 254 | 0.7s | tunes | `tests/tunes/experiments.spec.ts:93` | Setup Engineer experiments › API creation seeds v1 from selected ACC and AC Evo setups | pass |
| 255 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — raw telemetry (/ac-evo/raw) | pass |
| 256 | 0.7s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:29` | F1 2025 compare handles incomplete selection without route errors | pass |
| 257 | 0.7s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:29` | Assetto Corsa Competizione compare handles incomplete selection without route errors | pass |
| 258 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:61` | iRacing hides unsupported features | pass |
| 259 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — tracks (/ac-evo/tracks) | pass |
| 260 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — sessions (/iracing/sessions) | pass |
| 261 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — driver (/acc/driver) | pass |
| 262 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — setups (/ac-evo/setups) | pass |
| 263 | 0.7s | cars-catalogue | `packages/cars-catalogue/test/e2e/lmu-cars.spec.ts:5` | Le Mans Ultimate cars preserve search and class filtering through the real API | pass |
| 264 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — experiments (/ac-evo/experiments) | pass |
| 265 | 0.7s | seeded-imports | `packages/game-lmu/test/e2e/browser/tracks/tracks.spec.ts:3` | LMU track cards center visible outlines within their map panels | pass |
| 266 | 0.7s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:29` | Assetto Corsa EVO compare handles incomplete selection without route errors | pass |
| 267 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:34` | Global — home (/) | pass |
| 268 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — driver (/ac-evo/driver) | pass |
| 269 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — sessions (/f125/sessions) | pass |
| 270 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — raw telemetry (/acc/raw) | pass |
| 271 | 0.7s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:29` | Forza Motorsport 2023 compare handles incomplete selection without route errors | pass |
| 272 | 0.7s | seeded-e2e | `tests/seeded/compare/game-cases.spec.ts:29` | iRacing compare handles incomplete selection without route errors | pass |
| 273 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — compare (/ac-evo/compare) | pass |
| 274 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — chats (/ac-evo/chats) | pass |
| 275 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — track laps (/fm23/tracks/5/laps) | pass |
| 276 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — track info (/f125/tracks/19/info) | pass |
| 277 | 0.7s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — cars (/iracing/cars) | pass |
| 278 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:61` | Forza Motorsport 2023 hides unsupported features | pass |
| 279 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — landing (/f125) | pass |
| 280 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — track laps (/f125/tracks/19/laps) | pass |
| 281 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — sessions (/fm23/sessions) | pass |
| 282 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — analyse (/acc/sessions/analyse) | pass |
| 283 | 0.6s | cars-catalogue | `packages/cars-catalogue/test/e2e/cars.spec.ts:15` | Assetto Corsa EVO cars expose explicit catalog interactions | pass |
| 284 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:34` | Global — portable combo 1 (/portable/combo-1) | pass |
| 285 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa EVO — analyse (/ac-evo/sessions/analyse) | pass |
| 286 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:34` | Global — developer tools (/dev) | pass |
| 287 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Assetto Corsa Competizione — compare (/acc/compare) | pass |
| 288 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:34` | Global — portable catalogue (/portable) | pass |
| 289 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — experiments (/f125/experiments) | pass |
| 290 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — analyse (/iracing/sessions/analyse) | pass |
| 291 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — compare (/fm23/compare) | pass |
| 292 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — track laps (/iracing/tracks/192/laps) | pass |
| 293 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:34` | Global — portable combo 2 (/portable/combo-2) | pass |
| 294 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — chats (/iracing/chats) | pass |
| 295 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — driver (/fm23/driver) | pass |
| 296 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — setups (/fm23/setups) | pass |
| 297 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — cars (/f125/cars) | pass |
| 298 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — analyse (/fm23/sessions/analyse) | pass |
| 299 | 0.6s | session-analyse | `packages/session-analyse/test/e2e/group-review.spec.ts:192` | Analyse session route rejects mixed session and lap selections | pass |
| 300 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — track info (/iracing/tracks/192/info) | pass |
| 301 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — driver (/iracing/driver) | pass |
| 302 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:34` | Global — live (/live) | pass |
| 303 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — raw telemetry (/f125/raw) | pass |
| 304 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — chats (/fm23/chats) | pass |
| 305 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | iRacing — raw telemetry (/iracing/raw) | pass |
| 306 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — track info (/fm23/tracks/5/info) | pass |
| 307 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — driver (/f125/driver) | pass |
| 308 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — analyse (/f125/sessions/analyse) | pass |
| 309 | 0.6s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — tracks (/f125/tracks) | pass |
| 310 | 0.5s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — compare (/f125/compare) | pass |
| 311 | 0.5s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — tracks (/fm23/tracks) | pass |
| 312 | 0.5s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | F1 2025 — chats (/f125/chats) | pass |
| 313 | 0.5s | seeded-routes | `tests/seeded/routes/health.spec.ts:43` | Forza Motorsport 2023 — raw telemetry (/fm23/raw) | pass |
| 314 | 0.4s | fresh-install | `tests/fresh-install/recording-location-migration.spec.ts:5` | an empty recording folder does not show a migration dialog | pass |
| 315 | 0.2s | session-analyse | `packages/session-analyse/test/e2e/api.spec.ts:7` | review APIs validate boundaries, preserve ordering, and isolate sessions | pass |
| 316 | 0.0s | seeded-e2e | `tests/seeded/dev-tools/recording.spec.ts:7` | developer recording APIs isolate empty artifacts and report invalid recordings | pass |
| 317 | 0.0s | seeded-e2e | `tests/seeded/dev-tools/ac-evo.spec.ts:61` | developer AC Evo native inspection APIs report provider status honestly | pass |
