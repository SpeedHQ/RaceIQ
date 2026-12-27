# ReplayData checklist

One line per browser test. Tick a line only when the old test is gone or kept, and name the result:
`unit`, `integration`, `covered`, `dropped` or `journey`, then the path and test name.

## `packages/lap-replay/test/e2e/analyse/time-loss.spec.ts`

- [ ] 54: Time loss agrees between session analysis, replay and Compare →
- [ ] 82: Time loss fits the page and shows every lap's line through a selected corner →
- [ ] 106: Experiments review shows the time loss of its laps →
- [ ] 134: Time loss marker follows playback and corners move the replay →
- [ ] 155: Time loss explains a session without a second valid lap →
- [ ] 164: Time loss keeps its lap list when a lap has no other lap on its route →
- [ ] 177: Time loss shows the whole lap when a track has no corner data →
- [ ] 189: Time loss recovers from a telemetry failure →
- [ ] 205: Laps from different tracks never open a Time loss comparison →
- [ ] 219: Time loss is translated and fits a phone →

## `packages/lap-replay/test/e2e/analyse/progressive-replay.spec.ts`

- [ ] 103: S1: is usable with only the part under the cursor →
- [ ] 119: S2: waits at the edge of what is loaded and goes on by itself →
- [ ] 151: S3: loads the last position of several fast jumps first →
- [ ] 171: S4: a part that fails leaves the rest usable and loads again on Retry →
- [ ] 187: S5: recovers at the same position when the recording changes while it loads →
- [ ] 200: S6 and S7: a lap without slices loads whole and shows what the loaded parts showed →
- [ ] 213: S8: a lap deleted while it loads shows that it was not found →

## `packages/lap-replay/test/e2e/analyse/corner-actions.spec.ts`

- [ ] 155: solo analysis and chat actions highlight the focused segment and play entry to exit →
- [ ] 260: Space on the focused chat reference moves the playhead to the corner entry instead of toggling playback →
- [ ] 312: stale analysis from another lap exposes no action and cannot seek →

## `packages/lap-replay/test/e2e/analyse/corner-actions-compare.spec.ts`

- [ ] 103: compare linked A/B focus highlights both bounds and targets each lap →

## `packages/lap-replay/test/e2e/analyse/spectate-cold-frame.spec.ts`

- [ ] 19: recording frame request waits for initialization and renders requested frame →
- [ ] 56: recording frame request rejects when scene unmounts before initialization →

## `packages/lap-replay/test/e2e/compare/spectate-focus.spec.ts`

- [ ] 18: ${gameId} focus colors both surfaces without changing replay →
- [ ] 217: f1-2025 Fuel tab shows stable ERS mode bands →
- [ ] 262: AC EVO Replay and Spectate use KERS charge from the native capture, including zero →
