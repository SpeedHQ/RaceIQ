# Compare checklist

One line per browser test. Tick a line only when the old test is gone or kept, and name the result:
`unit`, `integration`, `covered`, `dropped` or `journey`, then the path and test name.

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

## `packages/lap-replay/test/e2e/compare/evo-car.spec.ts`

- [ ] 6: AC EVO replay requests the installed car and keeps virtual wheels on the bundled car →

## `packages/lap-replay/test/e2e/compare/f1-car.spec.ts`

- [ ] 7: F1 replay requests the installed car and keeps virtual wheels on the bundled car →

## `packages/lap-replay/test/e2e/compare/fm-scene.spec.ts`

- [ ] 57: FM scenery requests the installed car and falls back to the catalog car on 404 →
- [ ] 91: FM venue 503 falls back to the standard replay without an error →
- [ ] 108: FM real installed scene streams venue and car →

## `packages/lap-replay/test/e2e/compare/lmu-scene.spec.ts`

- [ ] 51: LMU replay shows the installed track with a bundled car and follows a folder change →
- [ ] 93: LMU replay keeps the standard replay with ${name} →

## `packages/lap-replay/test/e2e/compare/spectate-cache.spec.ts`

- [ ] 5: Spectate defaults and shares ${resource} work across view switches →

## `packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts`

- [ ] 19: Space activates focused Spectate controls and drives playback elsewhere →
- [ ] 73: Spectate toggles paired tire trails and seeks recorded sector splits →
- [ ] 122: Spectate bottom balance follows both cars through playback and seeks →
- [ ] 170: Spectate forwards native gestures and device pixel ratio changes →

## `packages/lap-replay/test/e2e/compare/spectate-data.spec.ts`

- [ ] 6: ACC Spectate preserves recorded gaps and recovers beyond them →
- [ ] 67: iRacing Spectate projects measured geography without native world positions →
- [ ] 173: FM Spectate segment seeking retargets and pauses →
- [ ] 230: FM Spectate paints between page playback publications →

## `packages/lap-replay/test/e2e/compare/spectate-field.spec.ts`

- [ ] 130: X1 U2 X4 draws the fastest 98 laps where they were recorded, by time and by position →
- [ ] 168: X2 plays across window edges without a gap →
- [ ] 202: X3 U3 U4 a jump into an unloaded part holds the last frame and loads only the final position →
- [ ] 233: U5 a failed window keeps the last frame and Retry loads it →
- [ ] 249: U8 changing lap A rebuilds the field for the new pair →
- [ ] 260: RU5 RU6 stays off by default, works from the keyboard and is remembered →
- [ ] 282: RU4 98 more cars cost little CPU per drawn frame →
- [ ] 320: X5 U6 a deleted and a damaged lap are counted while the others play →
- [ ] 351: U1 adds every comparable lap when there are fewer than chosen →
- [ ] 364: U7 a game without car positions disables the control and says why →

## `packages/lap-replay/test/e2e/compare/spectate-focus.spec.ts`

- [ ] 14: ${gameId} focus colors both surfaces without changing replay →
- [ ] 223: f1-2025 Fuel tab shows stable ERS mode bands →
- [ ] 267: AC EVO Replay and Spectate use KERS charge from the native capture, including zero →

## `packages/lap-replay/test/e2e/compare/spectate-insights.spec.ts`

- [ ] 12: Spectate Insights switches A/B and seeks native events at ${viewport.width}px →

## `packages/lap-replay/test/e2e/compare/spectate-native-camera.spec.ts`

- [ ] 4: F1 Spectate camera follows playback without catch-up rubberbanding at close zoom →

## `packages/lap-replay/test/e2e/compare/spectate-preferences.spec.ts`

- [ ] 49: Spectate panel headers stay aligned and remember opened panels →
- [ ] 136: Spectate Data switches one recorded lap at a time and follows seeks →
- [ ] 207: Spectate remembers vertical toolbar toggles across view changes and reloads →
- [ ] 283: Compare toolbar controls telemetry and AI across both views →
- [ ] 388: Spectate categories filter channels and browser remembers the selected time window →
- [ ] 428: F1 scenery stays off unless selected, then starts before lap telemetry in Replay and Spectate →
- [ ] 501: F1 Spectate displays recorded string enum modes and keeps locked B motion registered →
- [ ] 586: 3D toggle preferences persist across reloads and Replay/Spectate navigation →
- [ ] 658: AMS2 Spectate renders animated suspension for both cars →

## `packages/lap-replay/test/e2e/compare/spectate-transition.spec.ts`

- [ ] 7: ${gameId} zooms smoothly between stable zoom states and keeps badges independent →

## `packages/lap-replay/test/e2e/compare/spectate.spec.ts`

- [ ] 33: ${game.name} Spectate uses recorded replay and keeps controls/layout coherent →
