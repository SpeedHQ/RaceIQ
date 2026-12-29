# Audit of the browser tests

Input for the [migration plan](browser-smoke-only-plan.md). Four reviewers read every browser test and its nearest cheaper tests on 2026-12-27, at commit `5fd1913b4`. They ran nothing. Line numbers belong to that commit; times are estimates from one local run. Check a row against the current code before acting on it.

## Step 1: race strategy

Three smokes are enough. The other 69 of 72 tests leave the browser lane, or 67 if you keep the two browser-only ones. Nothing was run; per-test seconds are my estimates.

Specs: `packages/race-strategy/test/e2e/`. `U/` = `test/unit/`, `I/` = `test/integration/`, same package.

### 1. SMOKE (3, ~66 s before trimming)
|Test|Proves|Sec|
|---|---|---|
|`race-strategist.spec.ts:81`|Generate from recorded laps, strategist edits, save, reopen. Drop undo and stale states|~34|
|`live-quick-plan.spec.ts:7`|Plan while driving, live card and timeline show it. Drop missing-data steps|~10|
|`stint-strategy.spec.ts:47`|Debrief shows stint cards, chart, comparison. Drop mobile, anchor and empty states|~22|

`race-plan.spec.ts:91` is no longer needed: the strategist smoke also generates, saves and reopens. If you want a smoke without the fake chat model, swap `:91` back in.

**Already in `apps/e2e/tests/smoke/`** (I read `:90` and `:105`; the rest by title):
- `journey.spec.ts`: live dashboard `:33`, laps saved `:43`, Analyse `:50`, session review `:55`, Compare `:66`, export/import `:73`, settings after restart `:90`, game home pages `:105`
- `upgrade.spec.ts:6`: database upgrade
- `first-run.spec.ts:5`: setup wizard

None covers race strategy.

### 2. Everything else
U = to unit, I = to integration, C = already covered, B = browser-only. **Extract** = logic is private to a component today.

|Spec|U|I|C|B|Unit target, or why integration|Covered by|Effort|
|---|---|---|---|---|---|---|---|
|`stint-strategy`|7|1|3|1|**Extract** `buildPlots`, `statsText`, `hasFuelData`, `resolveSessionId`, `isStaleCursorError`, `liveIdentity`; render `EstimateEntry`. I: F1 packets never suggest refuelling|`:685` `I/stint-strategy-live.test.ts:31`; `:758` `I/strategy-baseline-live.test.ts:46`; `:964` `U/strategy-adherence-model.test.ts:250`|L|
|`race-plan`|11|0|3|0|**Extract** `generatorReadiness`, `nameIssues`, `filterPlans`, `disambiguatedLabel`, compound shortcuts, unsaved-changes check, plan query options. Exported already: `generatorErrors`, `generateRacePlanStints`, `isRacePlanApplicable`|`:91` strategist smoke, `I/generation-evidence.test.ts:30`; `:235` `I/race-plan.test.ts:257,323`; `:813` `U/race-plan-projection.test.ts:22`|L|
|`race-plan-optimizer`|1|2|2|0|**Extract** `pitStopLimitIssues`. I: F1 packet and LMU REST forecasts|`:234` `I/pace-evidence-routes.test.ts:324`; `:287` same file `:256`|M|
|`race-plan-live`|0|2|2|0|I: two sockets with a late joiner; event order after restart|`:30` live smoke; `:135` `U/damage-cost.test.ts:20,57,93`, `I/race-plan-execution-live.test.ts:448`|M|
|`lmu-live-strategy`|0|1|0|0|I: native energy to live snapshot. Graph states: `buildStrategyAdherence`|–|M|
|`strategy-recalculation`|2|0|1|0|`generateRacePlanStints` energy limit (**no unit test found**); **extract** `clearsCapacity`|`:175` `U/generate-race-plan.test.ts:53`|S|
|`planner-review-fixes`|2|0|0|0|**Extract** `splittableIndex`, `splitStint`; render fields disabled|–|S|
|`settings-ui`|1|0|0|0|**Extract** `draftValidity`, `withoutOverride`|–|S|
|`dialog`|0|0|0|1|See section 3|–|–|
|`auto-race-plan`|1|1|6|0|Render `AutoPlanBadge`, `AutoPlanStatusText`. I: AC Evo timed and time-attack packets|`I/auto-race-plan.test.ts`: `:59`→`195,241,257`; `:81`→`390`; `:101`→`339`; `:125`→`302`; `:168`→`166`; `:188`→`159`|S|
|`storage-failure`|0|6|0|0|I: SQLite failure and recovery. Also render the `PitEstimateDialog` alert|–|M|
|`contract`|0|4|0|0|I: ingestion, HTTP, restart, rollback. Drop the write-failure phase of `:92`; `storage-failure:14` repeats it|–|M|
|`fuel-units`|1|4|0|0|**Extract** `compatibleMetric`, `difference`. I: packets to stored rates|–|M|
|`strategy-backfill`|0|2|0|0|I: startup repair against real rows|–|M|
|`tire-thresholds`|0|1|0|0|I: settings to live frames; no DOM assertion today|–|S|

**Add before deleting "covered" tests.** The covering tests lack:
- **Rendering:** option rows and selection, damage section, automatic-plan text, stint and next-stop text, "tires carried over"
- **Wiring:** margin field (`marginFraction`), plan picker, Keep and Adopt buttons
- **Live updates:** history clearing on a second page, refresh after source deletion, no request polling, snapshot revision order
- **Data:** PI mismatch in `isRacePlanApplicable`; pins after a real restart; damage-measured and repair-advice events

**Unit setup:** Bun with `renderToStaticMarkup` works today (`packages/settings/test/unit/launch-on-login-control.test.tsx`). I found no DOM test library in the package manifests. Without one, unit tests can check disabled state, copy and query options, but not clicks, effects or focus.

### 3. BROWSER-ONLY (2, ~37 s)
|Test|Only a browser shows|Lost if dropped|
|---|---|---|
|`stint-strategy:244`|Chart geometry: 24 px targets, 11 px labels, no overflow on mobile|Points too small to hit, charts overflowing|
|`dialog:5`|Timeline dialog fits a narrow screen|Sideways scrolling on phones|

Both break your "no layout variants" rule, so I recommend dropping them. Their focus and Escape checks need a DOM library to become unit tests. No test here uses canvas, WebGL, audio or pointer capture.

### 4. Totals
|Class|Tests|Seconds (est.)|
|---|---|---|
|SMOKE|3|~66|
|TO-UNIT|26|~355|
|TO-INTEGRATION|24|~415|
|ALREADY-COVERED|17|~258|
|BROWSER-ONLY|2|~37|
|**Total**|**72**|**1,131** (from `times.tsv`)|

- **Real saving:** up to ~650 s from the unit, covered and browser-only rows, less the cost of new tests.
- **Little saving:** integration moves keep most of their ingestion and restart time. Files must be split to fit the 30 s `core` limit.
- **Biggest accepted risk:** `race-plan:645`, the unsaved-changes prompt. A unit test can prove when it should appear, but not that router navigation is actually blocked. If that breaks, drivers lose unsaved edits.

## Step 2: overlays, settings, setups and LMU

### 1. SMOKE: 4 tests, ~74 s

| Test | Proves | Est. s |
|---|---|---|
| `overlay-widgets.spec.ts:84` | Live packets reach overlay widgets | 20 |
| `overlay-layout.spec.ts:52` | Edit, save and reload an overlay layout | 6 |
| `f1-lifecycle.spec.ts:7` | Experiment: create, import laps, review | 9 |
| `lmu-opponents.spec.ts:631` | Replay and compare an LMU opponent; first to cut | 39 before trimming |

- **`journey.spec.ts` covers:** live dashboard :33, laps listed :43, replay :50, Analyse and session review :55, Compare :66, export/import :73, settings after restart :90, every game's home page after that.
- **Other smoke files:** `first-run.spec.ts:5` covers the wizard. `upgrade.spec.ts` covers upgrade; I saw only part of it.
- **Not covered there:** overlays, experiments, opponents.

### 2. Everything else

U = unit, I = integration, A = already covered, B = browser-only. "Extract" = logic must leave its component or hook first.

| Spec | U/I/A/B | Target or covering test | Extract | Effort |
|---|---|---|---|---|
| `lmu-opponents` | 5/3/0/3 | U: index-state text, comparable-lap picker, `SessionOpponentTable`, mobile selection. I: :722 and :1191 → `opponent-routes.test.ts`; :1322 → `lmu-export-import-roundtrip.test.ts` | Picker | L |
| `sessions-opponent-cold-load` | 1/0/0/0 | `SessionLapTable`, `AnalyseButton`, `ProcessingStatus` | No | S |
| `lmu-opponent-removal` | 1/0/0/0 | `OpponentRemovalControls`; backend: `opponent-removal.test.ts:46` | Yes | M |
| `lmu-recording-policy` | 2/0/0/0 | Toggle and rollback | Yes | M |
| `tracks` | 1/0/0/0 | Outline fit behind `TrackCardVisual` | Yes | S |
| `overlay-widgets` | 0/2/2/0 | I: AC Evo and iRacing real parsing. A: `session.test.ts:7`, `flags.test.ts:85`, `relative.test.ts:8`, `streaming-data.test.ts:70` | No | M |
| `overlay-practice-widgets` | 4/0/1/0 | U: `projectInputMarkers`, `projectPit`; no unit tests found. A: `preset-routes.test.ts:137` | No | M |
| `overlay-segments-widget` | 2/0/0/0 | `projectSegments`, `segmentTone` | No | S |
| `overlay-active-layout` | 6/0/6/0 | U: `useOverlayLayout`, `useOverlayPageDocument`, `OverlayPresetControls`. A: `layout-routes.test.ts:92,110,133,190`; `host-channel.test.ts:338,356,365` | Yes | L |
| `overlay-presets` | 2/0/4/0 | U: Practice starter bounds, refresh on notification. A: `preset-routes.test.ts:65,80,89,104`; `overlay-starter-presets.test.ts:54,106` | Refresh | M |
| `overlay-layout` | 3/0/1/0 | U: unsupported page, redirect, draft after failed save. A: `layout.test.ts:77`, `layout-routes.test.ts:121` | Partly | M |
| `overlay-layout-preview` | 4/0/1/2 | U: `moveRect`, key mapping, inspector, host controls. A: `overlay-layout-editor.test.ts:61` | Key mapping | M |
| `overlay-experiment` | 4/0/1/0 | U: `ExperimentPanel`, `useExperimentActions`, revision guard `queries/experiments.ts:213`, `ExperimentWidgetOffer`. A: `experiment-run.test.ts:18` | Partly | M |
| `ai` | 3/0/1/0 | U: `providerKeyStatus`, `useAiModelData` states. A: `settings-routes.test.ts:161` | Partly | M |
| `storage` | 3/0/0/0 | `StorageSection`: empty, retry, refresh interval | Yes | M |
| `accessible-sections` | 1/0/0/0 | Labels and state changes per section | Partly | M |
| `game-installs` | 0/1/0/0 | HTTP, filesystem and saved settings; no route test found | No | M |
| `persistence` | 0/0/1/0 | `journey.spec.ts:90` | No | S |
| `ac-evo-start-and-run` | 2/1/2/1 | U: `matching.ts`, `setup-file.ts`, `ExperimentPanel`. I: :77, real setup file → v1 → restore. A: `run-service.test.ts:107` | Partly | L |
| `deletion` | 1/0/2/0 | U: delete-allowed decision. A: `tune-deletion-guard.test.ts:33,59,78` | Yes | S |
| `disposable-lifecycle` | 0/3/0/0 | HTTP + database: versions, comparison, lap import | No | L |
| `catalogue` | 2/0/0/0 | Filters and pages → `tune-browser-model.test.ts` | Yes | M |

"Already covered" means the rule is proven, not the UI around it. Missing:
- **Overlays:** "Active" label, delete dialog, duplicate-name text, page refetch, real FM channel mapping.
- **Setups:** deletion usage dialog and "not linked" text, ACC/F1 start button.
- **Settings:** AI failed-save rollback, restoring the original values.

### 3. BROWSER-ONLY: 6 tests

| Test | Protection lost if dropped |
|---|---|
| `lmu-opponents:81` | Energy colours actually painted on canvas |
| `lmu-opponents:1071` | Back restores scroll position |
| `lmu-opponents:1157` | Long opponent table scrolls inside its row |
| `overlay-layout-preview:135` | Pointer drag and resize |
| `overlay-layout-preview:206` | Ctrl+click group drag on the overlay canvas |
| `ac-evo-start-and-run:169` | No sideways scroll at 360 px |

Recommend dropping all six as separate tests, with one drag step added to `overlay-layout:52`. Moving `lmu-opponents:636` and `:1295` to unit also loses real mobile layout proof.

### 4. Totals

Per-class seconds are my estimates; `times.tsv` has file totals only.

| Class | Tests | Est. s |
|---|---|---|
| SMOKE | 4 | 74 |
| TO-UNIT | 47 | 487 |
| TO-INTEGRATION | 10 | 174 |
| ALREADY-COVERED | 22 | 160 |
| BROWSER-ONLY | 6 | 69 |
| **Total** | **89** | **964** |

About 890 s leaves Playwright, before replacement-test cost; the LMU integration moves keep their import cost. Write the extracted unit tests before deleting their specs, or failed-save and unsaved-edit protection goes untested.

## Step 3: replay, session review and sessions

LR = `packages/lap-replay/test/e2e`; units without a path are in `packages/lap-replay/test/unit`. Nothing run. Covering tests cited were read.

### 1. SMOKE: 3 tests, ~26 s

| Journey | Test | Proves | s |
|---|---|---|---|
| Watch two laps in 3D | `LR/compare/spectate.spec.ts:33`, FM only | Recorded laps render, seek, play | 18 |
| Review a session | `packages/session-analyse/test/e2e/group-review.spec.ts:419` | Debrief matches recording, opens replay | 6 |
| Delete a session | `packages/sessions-page/test/e2e/lifecycle.spec.ts:8` | UI deletion removes only that session | 2 |

Trim the first two to the happy path. Add workspace `:13`'s non-blank pixel check to Spectate.

`journey.spec.ts` already covers live dashboard, laps saved/listed, open in Analyse (`:50`), session review (`:55`), Compare (`:66`), export/import (`:73`), settings restart, home pages. Database upgrade is in `smoke/upgrade.spec.ts:6` and the setup wizard in `fresh-install.spec.ts`, not `journey.spec.ts`. Its `:50` only checks the slider: add pressing Play, and single-lap replay needs no separate smoke.

### 2. Everything else

U = TO-UNIT, I = TO-INTEGRATION, C = ALREADY-COVERED, B = BROWSER-ONLY. "Static" = `renderToStaticMarkup`: no clicks or effects, so handlers need extracting.

| Spec | U/I/C/B | Unit target or covering test; what C lacks | Extract? | Effort |
|---|---|---|---|---|
| spectate-preferences | 5/0/3/1 | U: `useSceneMode` write, `SpectateDataPanel`, join `spectate-preferences.test.ts` (reads only today). C: `:428`→`replay-scenery-preload.test.ts:32,45`; `:501`→`spectate-replay.test.ts:929`; `:658`→`spectate-runtime.test.ts:117`. Lacks page wiring. | yes | M |
| spectate-field | 2/0/7/1 | U: static `ReplayFieldControl`; `supported`. C: `replay-field.test.ts:150` (X2), `:167,74` (X3), `:182` (U5), `:245` (U1, U8); X1, X5→backend `replay-window.test.ts` RB1, RB5. Lacks drawn dots, status text. | `supported` | S |
| spectate-focus | 0/1/3/0 | C: `spectate-focus.test.ts:56`, `spectate-ers-mode.test.ts:31`; lacks canvas and map colours. I: `:267` KERS, capture → parser → stored lap. | no | M |
| spectate (ACC) | 1/0/0/0 | `buildSpectateChannels` with ACC channels | no | S |
| spectate-camera | 3/0/0/1 | Space-key rule; trail mode cycle and split seek; balance text | yes | M |
| spectate-data | 0/0/3/1 | C: `spectate-replay.test.ts:943` gaps; `:1056,1067,1092` GPS; `:643` retarget. Lacks rendered "—", segment map. | no | – |
| spectate-insights | 0/0/2/0 | C: `spectate-replay.test.ts:515`; lacks A/B tabs, phone width | no | – |
| spectate-cache | 2/0/0/0 | Replay query keys and cache time, real `QueryClient` | yes | M |
| f1-car, evo-car | 2/0/0/0 | `SpectateSceneRuntime.loadCar` fallback; join `spectate-runtime.test.ts` | maybe | M |
| fm-scene | 1/0/1/0 | U: car 404 fallback, same place. C: `replay-scenery-preload.test.ts:236`; lacks on-screen fallback. | no | S |
| transition, native-camera | 0/0/0/2 | See section 3 | – | – |
| workspace | 5/0/1/0 | U: arrow-key frame index (`SingleReplaySession`), panel resize (`SpectateWorkspace`), no-distance case in `segment-data.test.ts`. C: `:500`→`spectate-replay.test.ts:1197`; lacks tooltips, heave. | yes | L |
| time-loss | 8/0/0/2 | Static `TimeLossView`, `TimeLossPanel`; `referenceLaps`; playhead; Compare lap pairing | partly | M |
| corner-actions | 2/0/1/0 | U: static `AnalysisDisplay` with stale `lapId`; chat Space key. C: `:152`→`test/integration/corner-focus-session.test.ts:6`; lacks highlight, solo loop. | key rule | M |
| corner-actions-compare | 0/0/1/0 | C: same test `:6`; lacks two highlights | no | – |
| tab-order, panel-stack | 5/0/0/0 | Order, stack, `parseLayout` in `SpectateWorkspace` | yes | L, shared with workspace |
| progressive-replay | 0/0/7/0 | C: `packages/client-platform/test/unit/replay-parts.test.ts:39` S1, `:55` S3, `:82` S4, `:95,105` S5, `:125` S8; `replay-parts-lap.test.ts:232` S2, `:69` S6/S7. Lacks Retry button, "not found" text. | no | – |
| spectate-cold-frame | 0/0/2/0 | C: `spectate-runtime.test.ts:479,529`; lacks recording hook on `window` | no | – |
| mobile | 0/0/0/2 | See section 3 | – | – |
| group-review | 12/0/2/1 | U: `AnalyseRoute` validity, selection rules in `SessionLapSelectionDialog`, static `KpiStrip`, issue pins, racing-line trend, route redirects. C: `:108`→`journey.spec.ts:55` (lacks cleared URL parameters); `:137`→`lap-selection.test.ts:16,23` (lacks "Invalid" label). | yes | L |
| events | 1/0/1/2 | U: view preference. C: `session-events.test.ts:77` + `session-event-identity.test.ts:38`; lacks rollback alert, open/close. | yes | S |
| cleanup | 1/0/3/0 | U: dialog enable rule. C: `session-cleanup.test.ts:207,143,324,187`; lacks HTTP route, dialog. | yes | S |
| import | 0/1/3/0 | C: `:31`→`journey.spec.ts:73`; `:135`→`iracing-ibt.test.ts:62,183`; `:230`→`motec-import-result.test.ts:13`. Lacks file drop, busy states, IBT wizard. I: `:193` recheck, HTTP + database; no non-browser test found. | no | S |
| catalogue | 2/0/0/0 | Pagination; row links. Filters: `sessions-ownership.test.ts`. | yes | S |
| classification-migration | 1/0/0/0 | Dialog priority, limited results; join `classification-migration-dismiss.test.ts` | yes | M |
| navigation | 2/0/1/0 | U: lap sort; static `SessionLapTable` tyre cell. C: `:58`→`journey.spec.ts:50`; lacks AI panel. | sort | S |
| reprocessing | 3/0/0/0 | Static `LapReprocessProgress`; `applyLapMessage` in `useWebSocket.ts`; timer | timer | S |
| network-state | 1/0/0/0 | Static `SessionList`, `SessionToolbar`; existing setup | no | S |

`import:252` is skipped (fixtures absent) and `spectate-transition:7` fm-2023 is `fixme`; neither is counted. `LR/compare/lmu-scene.spec.ts` has no entry in `times.tsv`, so it is unclassified.

### 3. BROWSER-ONLY: 13 tests, ~118 s

| Tests | Protection lost if dropped |
|---|---|
| `spectate-camera:170` | Orbit drag continuing outside the canvas (pointer capture); pixel-ratio changes |
| `spectate-transition:7` | WebGPU zoom flicker |
| `spectate-native-camera:4` | Camera lag visible at close zoom |
| `spectate-data:230` | Real worker painting between page updates; nearest unit `spectate-replay.test.ts:643` |
| `spectate-field:282` | CPU cost of drawing 98 cars; nearest unit `replay-field.test.ts:128` times updates only |
| `spectate-preferences:49`, `time-loss:81,217`, `mobile:5` ×2, `group-review:507`, `events` widths ×2 | Overflow, clipping, misaligned headers. Units cannot measure CSS. |

If layout variants must leave regardless, the last row's 8 tests (~64 s) are simply lost. The first five are the strict list (~59 s). Real touch and mouse tab dragging also loses proof when `tab-order` moves.

### 4. Totals

Seconds are estimates: file time ÷ tests in file.

| Class | Tests | s |
|---|---|---|
| SMOKE | 3 | ~26 |
| TO-UNIT | 59 | ~419 |
| TO-INTEGRATION | 2 | ~21 |
| ALREADY-COVERED | 41 | ~303 |
| BROWSER-ONLY | 13 | ~118 |
| **Total** | **118** | **~887** |

- **Fastest win:** the 41 covered tests need no new tests if you accept the listed gaps.
- **Ingestion:** `spectate-field`'s 100-lap setup disappears only if RU4 (`:282`) also leaves the browser. The KERS and recheck tests still import a lap after moving.
- **Largest work:** extracting panel layout from `SpectateWorkspace`, needed by three specs.

## Step 4: app shell, cars and tracks

Per-test seconds are each file's time in `times.tsv` split evenly, so all are estimates. `answers` means `race-engineer-answers`.

### 1. SMOKE

**Already covered in `apps/e2e/tests/smoke/` (untimed)**

| Journey | Test |
|---|---|
| Live dashboard moves (F1) | `journey.spec.ts:33` |
| Laps saved and listed | `:43` |
| Open in Analyse | `:50` |
| Session review | `:55` |
| Compare | `:66` |
| Export/import | `:73` |
| Settings survive restart | `:90` |
| Every game's home | `:105` |
| Setup wizard | `first-run.spec.ts:5` |
| Database upgrade | `upgrade.spec.ts:6` |

**Keep 9 more (~54 s)**

| Test | Proves | s |
|---|---|---|
| `answers:93` | Ask the engineer, hear and read the answer. Trim to one question | 16 |
| `routes/health:33`, F1 only | Every F1 page opens without errors | 8 |
| `tunes/ac-evo:16` | Create, edit, delete a setup | 8 |
| `dash/replay:12` | Telemetry reaches dashes | 7 |
| `tunes/experiments:5` | Start an experiment | 3 |
| `chats/streamed-setup:6` | Chat reply streams | 3 |
| `tracks:127`, FM23 only | Find a track, open it | 3 |
| `cars:48`, FM23 only | Browse cars | 3 |
| `driver/profile:11`, FM23 only | Driver profile shows data | 3 |

Tracks and cars can merge, leaving 8. `setup/seeded-startup` (2 runs, 3 s) is a server-readiness gate, not a test. Keep it.

### 2. Everything else

U = TO-UNIT, I = TO-INTEGRATION, C = ALREADY-COVERED, B = BROWSER-ONLY. Unit targets marked † are [INFERENCE]: I located the file but did not read its logic.

| Spec | U/I/C/B | Target or covering test | Extract? | Effort |
|---|---|---|---|---|
| `live/answers` | 0/3/7/0 | See below | no | M |
| `live/race-engineer-callouts` | 0/0/1/0 | `radio-stream.test:49`, `race-engineer-conversation.test:146,168,178`. Lacks a full recorded race with real pages | no | S |
| `live/channels` | 0/4/1/0 | F1: `journey:33`. Others: `live-worker-*.test.ts`. Reconnect needs its own test | no | M |
| `live/lap-pace` | 2/0/0/0 | `LapPacePanel` | yes, props-only view | S |
| `live/driver-risk` | 2/0/0/0 | `RelativeWidget`, `RadarWidget`; join `relative.test`, `radar.test` | yes, marker/ring | S |
| `routes/health` | 0/0/1/6 | `/live`: `journey:33`. Lacks overflow check | no | S |
| `dash/live-mode` | 0/0/1/0 | `journey:33`. Lacks `/live/pit` | no | S |
| `dash/catalogue` | 2/0/0/0 | `DashCatalogue`† link building | yes | M |
| `dash/radio-playback` | 1/0/2/2 | `:145`→`radio-stream.test:27`, `:185`→`:49`. Lacks browser fallback when the port is blocked. `:251`→`LiveEngineerVoiceSettings`† | yes | M |
| `analyse/core-flow` | 1/0/0/0 | `useLapPlayback`, notes. Opening: `journey:50` | partly | M |
| `analyse/telemetry` | 5/0/0/0 | `MetricsPanel`, one fixture frame per game | no | M |
| `analyse/cross-game` | 5/0/0/4 | `MotecImportModal`†, `useReplaySceneryPreload`† | yes | M |
| `analyse/racing-line` | 4/1/1/1 | `:88`→`racing-line-routes.test:89`, lacks panel text. `:159`→ same file. Rest `RacingLinePanel`† | yes | M |
| `analyse/outdated-report` | 2/1/0/0 | `OutdatedReportNotice`†. `:145` needs report storage | no | M |
| `analyse/states`, `wheels-off-track` | 2/0/0/0 | `AnalyseWorkspaceStatus`†, corner naming | partly | S |
| `compare/interactions`, `base-flow` | 2/0/0/0 | Lap swap, cursor restore in `LapComparison`†. Opening: `journey:66` | yes | L |
| `compare/channels` | 2/0/0/0 | Channel list, Home/End order | yes | M |
| `compare/game-cases`, `stale-report` | 6/0/0/0 | URL lap selection, notice reason | yes | M |
| `compare/chart-zoom`, `ai-panel-design` | 0/0/0/2 | Closest: `comparison-fidelity.test`, `comparison-layout.test` | – | – |
| `chats/disposable-lifecycle` | 0/1/0/0 | Thread deletion, HTTP + DB | no | S |
| `chats/list-states`, `saved-workspace` | 3/0/0/0 | `ChatsPage`† states and links | yes | M |
| `dev-tools/server-import` | 0/2/0/0 | Disconnect route; dump import → DB | no | M |
| `dev-tools/viewer-state` | 2/0/0/0 | `DevStateViewer`† reducer | yes | M |
| `dev-tools/engineer-replay-opponents` | 3/0/1/0 | `:44`→`acc-opponent-standings.test:20,39`, lacks timeline clearance. Rest `useLiveEngineerReplayAudio`† and selection race | yes | M |
| `dev-tools/ac-evo`, `raw/ac-evo` | 0/0/2/0 | `e2e-migrated-dev-routes.test:107`. Lacks tabs | no | S |
| `raw/catalog` | 0/0/1/0 | `raw-telemetry-catalog.test:18,39`. Lacks live value change | no | S |
| `landing/landing` | 8/0/0/0 | `HomePage`†, `GameHomePage`†: periods, empty, error, hidden features. Opening: `journey:105` | yes | M |
| `driver/overview` | 8/0/2/1 | E2→`overview-route.test:52`, E6→`:87`; both lack card text. Rest `StyleFingerprintCard`, `FocusCards`, `CareerRecord`, `TraitRadar` | only E4, E8 | M |
| `driver/ai-advice` | 1/0/1/0 | E14→`runner.test:86`, lacks advice placement. E15→`run-status.ts`† | no | S |
| `driver/error-state` | 2/0/0/0 | `SectionError`†, `DriverDetails`† | yes | S |
| `driver/profile` | 4/0/0/0 | Card props per game | no | S |
| `driver/leave-to-home` | 1/0/0/0 | Route state while auth is pending | yes | M |
| `fresh-install` | 9/1/2/0 | `:61`→`first-run:5`; lacks its extra wizard assertions. `:301`→`dashboard-auth.test:293`; lacks login page and disable. `:495`→`recording-directory.test`. Rest `AppSidebar`†, `DashCatalogue`†, catalogue lists, share links | yes | L |
| `onboarding-migration-recovery` | 4/0/0/0 | `OnboardingModal`† step state, clipboard fallback | yes | M |
| `recording-location-migration` | 1/0/0/0 | `RecordingLayoutMigration`† at `fileCount: 0` | yes | S |
| `tunes/fm23` | 2/1/0/0 | Filters and validation; `buildRows` test exists. `:31` needs HTTP + DB | partly | M |
| `tunes/acc`, `ac-evo:81` | 3/0/0/0 | Form mapping, empty import folder | yes | S |
| `tunes/experiments` | 1/1/0/0 | `:54`→`experiment-setup-files.test.ts`, needs DB. `:89` streaming state | partly | S |
| `cars`, `lmu-cars` | 7/0/1/0 | `cars:96`→`logbook-derive.test:28`, lacks text. Rest shelves, search, error state | yes | M |
| `tracks` | 10/1/5/3 | See below | partly | L |
| `track-racing-line` | 2/0/0/0 | Source availability, saved choice | yes | S |

**`answers` detail**
- **TO-INTEGRATION:** `:164`, `:226`, `:258` → `race-engineer-queries.test.ts`. They compare answers with recorded game bytes. Recording ingestion stays; the browser and real-time feed go.
- **ALREADY-COVERED** (`conv` = `race-engineer-conversation.test`, `unit` = `engineer-queries.test`):
  - `:54` → `conv:239,288,410` and `engineer-questions-ui.test:35`. Lacks the settings link click.
  - `:109` → `conv:207`.
  - `:131` → `conv:468`. Lacks his own model winning over AI Chat's.
  - `:147` → `unit:318` and `race-engineer-queries.test:129`.
  - `:297` → `conv:326`.
  - `:307` → `conv:226`, `unit:105`.
  - `:328` → `unit:110,327`. Lacks real Forza bytes.

**`tracks` detail**
- **ALREADY-COVERED:**
  - `:233` → `logbook-derive.test:28`.
  - `:437` → `ac-evo-time-attack.test:32`.
  - `:677` → `pace-stats.test:45,80`.
  - `:728` → `lap-filters.test:36`.
  - `:783` → `lap-filters.test:29`.
  - All five lack the rendered page.
- **TO-UNIT:** `PacePanel` for `:748` and `:813`, and extracted `TrackLaps` state for `:767` and `:825`. Also `:40`, `:259`, `:275`, and `:127` for the three other games.
- **TO-INTEGRATION:** `:287`, lap deletion with session cleanup.

**Main cost:** I found no DOM test harness, only `renderToStaticMarkup`. Clicks, effects and hooks need extracted logic or a new harness. Zustand panels such as `LapPacePanel` probably render initial store state under static markup, hence the props-only view [INFERENCE].

### 3. BROWSER-ONLY

| Test | Protection lost |
|---|---|
| `cross-game:76`, `:119` ×3 | WebGL tyre trails, car models and overlays silently not drawing |
| `racing-line:46` | Personal line and brake markers missing from the 3D scene |
| `chart-zoom:123` | Drag zoom, double-click back, marker alignment |
| `radio-playback:122`, `:214` | Sound blocked until a gesture; audio cutting out on settings changes |
| `tracks:312`, `:612` | Road map drawing and pan/zoom; 3D road edges |
| `tracks:797` | Sticky header and filters on long lists |
| `overview:150` | Mobile layout hiding Details |
| `ai-panel-design:7` | Panel styling drift; weakest case, drop first |
| `health`, 6 other tests | Page crashes or sideways overflow in the other four games, streaming and dev pages |

If you keep any, I'd pick `cross-game:119` (one game), `chart-zoom:123` and `radio-playback:214`.

### 4. Totals

| Class | Tests | Est. s |
|---|---|---|
| SMOKE | 9 | 54 |
| TO-UNIT | 107 | 458 |
| TO-INTEGRATION | 16 | 137 |
| ALREADY-COVERED | 29 | 284 |
| BROWSER-ONLY | 19 | 149 |
| Startup gate | 2 | 3 |
| **Total** | **182** | **~1,085** |

Before deleting any ALREADY-COVERED test, add its "lacks" item as a unit test.
