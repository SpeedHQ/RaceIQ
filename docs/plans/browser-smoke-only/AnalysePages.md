# AnalysePages checklist

One line per browser test. Tick a line only when the old test is gone or kept, and name the result:
`unit`, `integration`, `covered`, `dropped` or `journey`, then the path and test name.

## `apps/e2e/tests/seeded/analyse/core-flow.spec.ts`

- [ ] 9: Analyse supports selection, playback, and notes →

## `apps/e2e/tests/seeded/analyse/cross-game.spec.ts`

- [ ] 7: Session MoTeC import locks current game selection →
- [ ] 30: F1 MoTeC import searches team cars and tracks without a setup picker →
- [ ] 58: Replay hides line similarity without a track racing line →
- [ ] 76: Replay cycles tire trail modes and remembers full-lap trails →
- [ ] 119: Replay model modes preserve wheels and racing-line overlays follow seeded availability for ${gameId} →
- [ ] 200: Replay remembers the scenery switch and keeps the recorded replay without ${gameId} installed →

## `apps/e2e/tests/seeded/analyse/outdated-report.spec.ts`

- [ ] 145: outdated report shows a notice and Regenerate replaces it with a current report →
- [ ] 177: re-detected lap keeps its report and shows the reason-specific notice →
- [ ] 193: failed regeneration keeps the outdated report and notice →

## `apps/e2e/tests/seeded/analyse/qwen-ai.spec.ts`

- [ ] 35: Analyse calls Qwen through frontend and returns structured output →
- [ ] 58: Analyse lap chat calls Qwen through frontend →
- [ ] 91: Compare chat calls Qwen through frontend →
- [ ] 118: Experiment setup chat calls Qwen through frontend →

## `apps/e2e/tests/seeded/analyse/racing-line.spec.ts`

- [ ] 49: AC Evo lap: overlay toggles personal line, brake markers and target speed series →
- [ ] 90: AC Evo lap: computing state precedes ready corner targets and grip envelope →
- [ ] 117: AC Evo lap: corner target row seeks replay to that corner →
- [ ] 149: AC Evo track-limits lap shows excursion segments with overlay on →
- [ ] 164: ACC demo laps build a personal line with corner targets →
- [ ] 176: AC Evo lap: generated racing line toggle appears for game lines and persists across reload →
- [ ] 198: F1 lap exposes the racing line panel and button, and skips the generated line mode without a game racing line →

## `apps/e2e/tests/seeded/analyse/states.spec.ts`

- [ ] 6: Analyse exposes loading and parse-error states →

## `apps/e2e/tests/seeded/analyse/telemetry.spec.ts`

- [ ] 70: ${game.name} Analyse renders changing values over one seeded lap →

## `apps/e2e/tests/seeded/analyse/wheels-off-track.spec.ts`

- [ ] 6: Analyse names the corner where a track-limits lap left the track →

## `apps/e2e/tests/seeded/compare/ai-panel-design.spec.ts`

- [ ] 7: Focus View AI panel shares Spectate header controls and panel styling →

## `apps/e2e/tests/seeded/compare/base-flow.spec.ts`

- [ ] 9: Compare restores bookmarked cursor on cached SPA navigation and resets it on lap selection →

## `apps/e2e/tests/seeded/compare/channels.spec.ts`

- [ ] 7: compare exposes recorded telemetry categories with per-wheel A/B charts →
- [ ] 45: Spectate, Focus View and Time loss keep their order and Home/End follow visual order →

## `apps/e2e/tests/seeded/compare/chart-zoom.spec.ts`

- [ ] 123: Compare chart zoom: consecutive zooms, double-click steps back, click keeps range, hover markers stay aligned →

## `apps/e2e/tests/seeded/compare/game-cases.spec.ts`

- [ ] 8: ${game.name} compare supports seeded pair when available →
- [ ] 24: Compare ignores a stale URL lap, shows the incomplete selection state, then compares after picking another F1 lap →

## `apps/e2e/tests/seeded/compare/interactions.spec.ts`

- [ ] 23: ${game.name} Compare renders distinct seeded traces, swaps laps in order, and keeps synchronized controls →

## `apps/e2e/tests/seeded/compare/stale-report.spec.ts`

- [ ] 11: re-detected lap keeps its compare report and shows the reason-specific notice →
