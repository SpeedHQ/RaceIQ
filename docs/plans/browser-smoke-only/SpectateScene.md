# SpectateScene checklist

One line per browser test. Tick a line only when the old test is gone or kept, and name the result:
`unit`, `integration`, `covered`, `dropped` or `journey`, then the path and test name.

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

## `packages/lap-replay/test/e2e/compare/spectate-camera.spec.ts`

- [ ] 19: Space activates focused Spectate controls and drives playback elsewhere →
- [ ] 73: Spectate toggles paired tire trails and seeks recorded sector splits →
- [ ] 122: Spectate bottom balance follows both cars through playback and seeks →
- [ ] 170: Spectate forwards native gestures and device pixel ratio changes →

## `packages/lap-replay/test/e2e/compare/spectate-native-camera.spec.ts`

- [ ] 8: F1 Spectate camera follows playback without catch-up rubberbanding at close zoom →

## `packages/lap-replay/test/e2e/compare/spectate-transition.spec.ts`

- [ ] 11: ${gameId} zooms smoothly between stable zoom states and keeps badges independent →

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

## `packages/lap-replay/test/e2e/compare/spectate-cache.spec.ts`

- [ ] 5: Spectate defaults and shares ${resource} work across view switches →

## `packages/lap-replay/test/e2e/compare/spectate-data.spec.ts`

- [ ] 6: ACC Spectate preserves recorded gaps and recovers beyond them →
- [ ] 67: iRacing Spectate projects measured geography without native world positions →
- [ ] 173: FM Spectate segment seeking retargets and pauses →
- [ ] 230: FM Spectate paints between page playback publications →

## `packages/lap-replay/test/e2e/compare/spectate-insights.spec.ts`

- [ ] 16: Spectate Insights switches A/B and seeks native events at ${viewport.width}px →

## `packages/lap-replay/test/e2e/compare/spectate-analytics.spec.ts`

- [ ] 16: Replay Data panel shows no analysis widgets; the Corners page analyses the section under the cursor →
- [ ] 37: Spectate Data panel shows no analysis widgets; the Corners page compares both laps in the same section →
- [ ] 59: Basics page docks its widgets under one section header and follows the cursor →

## `packages/lap-replay/test/e2e/compare/spectate.spec.ts`

- [ ] 36: ${game.name} Spectate uses recorded replay and keeps controls/layout coherent →
