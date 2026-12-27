# Replay checklist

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

- [ ] 46: AC Evo lap: overlay toggles personal line, brake markers and target speed series →
- [ ] 88: AC Evo lap: computing state precedes ready corner targets and grip envelope →
- [ ] 114: AC Evo lap: corner target row seeks replay to that corner →
- [ ] 146: AC Evo track-limits lap shows excursion segments with overlay on →
- [ ] 159: ACC demo laps build a personal line with corner targets →
- [ ] 171: AC Evo lap: generated racing line toggle appears for game lines and persists across reload →
- [ ] 193: F1 lap exposes the racing line panel and button, and skips the generated line mode without a game racing line →

## `apps/e2e/tests/seeded/analyse/states.spec.ts`

- [ ] 6: Analyse exposes loading and parse-error states →

## `apps/e2e/tests/seeded/analyse/telemetry.spec.ts`

- [ ] 68: ${game.name} Analyse renders changing values over one seeded lap →

## `apps/e2e/tests/seeded/analyse/wheels-off-track.spec.ts`

- [ ] 6: Analyse names the corner where a track-limits lap left the track →

## `packages/lap-replay/test/e2e/analyse/corner-actions-compare.spec.ts`

- [ ] 101: compare linked A/B focus highlights both bounds and targets each lap →

## `packages/lap-replay/test/e2e/analyse/corner-actions.spec.ts`

- [ ] 152: solo analysis and chat actions highlight the focused segment and play entry to exit →
- [ ] 259: Space on the focused chat reference moves the playhead to the corner entry instead of toggling playback →
- [ ] 311: stale analysis from another lap exposes no action and cannot seek →

## `packages/lap-replay/test/e2e/analyse/mobile.spec.ts`

- [ ] 5: Replay keeps mobile controls and compact dashboard usable for ${gameId} →

## `packages/lap-replay/test/e2e/analyse/panel-stack.spec.ts`

- [ ] 23: Spectate tabs stack above and below panels to share a column →

## `packages/lap-replay/test/e2e/analyse/progressive-replay.spec.ts`

- [ ] 103: S1: is usable with only the part under the cursor →
- [ ] 119: S2: waits at the edge of what is loaded and goes on by itself →
- [ ] 151: S3: loads the last position of several fast jumps first →
- [ ] 171: S4: a part that fails leaves the rest usable and loads again on Retry →
- [ ] 187: S5: recovers at the same position when the recording changes while it loads →
- [ ] 200: S6 and S7: a lap without slices loads whole and shows what the loaded parts showed →
- [ ] 213: S8: a lap deleted while it loads shows that it was not found →

## `packages/lap-replay/test/e2e/analyse/spectate-cold-frame.spec.ts`

- [ ] 19: recording frame request waits for initialization and renders requested frame →
- [ ] 56: recording frame request rejects when scene unmounts before initialization →

## `packages/lap-replay/test/e2e/analyse/tab-order.spec.ts`

- [ ] 10: ${single ? "Replay" : "Spectate"} tabs retain drag order and open state at ${width}px →

## `packages/lap-replay/test/e2e/analyse/time-loss.spec.ts`

- [ ] 54: Time loss agrees between session analysis, replay and Compare →
- [ ] 81: Time loss fits the page and shows every lap's line through a selected corner →
- [ ] 105: Experiments review shows the time loss of its laps →
- [ ] 133: Time loss marker follows playback and corners move the replay →
- [ ] 154: Time loss explains a session without a second valid lap →
- [ ] 163: Time loss keeps its lap list when a lap has no other lap on its route →
- [ ] 176: Time loss shows the whole lap when a track has no corner data →
- [ ] 188: Time loss recovers from a telemetry failure →
- [ ] 204: Laps from different tracks never open a Time loss comparison →
- [ ] 217: Time loss is translated and fits a phone →

## `packages/lap-replay/test/e2e/analyse/workspace.spec.ts`

- [ ] 13: Replay workspace panels preserve playback and insight seeks at ${viewport.width}px →
- [ ] 234: Replay and Spectate resize the right panel section and neighboring panels at ${viewport.width}px →
- [ ] 418: Replay arrow shortcuts step native frames without stealing control keys →
- [ ] 462: Replay segment timings retain position-based fallback without native distance →
- [ ] 500: AMS2 reduced-rate Polo replay keeps the car and telemetry visible between recorded frames →
