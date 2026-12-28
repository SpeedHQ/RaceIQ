# Proximity radar — backend plan

Contract: [proximity-radar-contract.md](proximity-radar-contract.md)

## Scope

Owned files:
- `packages/live-engineer-core/src/proximity-radar.ts` (new `ProximityRadar` processor)
- `packages/live-engineer-core/test/unit/proximity-radar.test.ts` (new)
- `packages/live-engineer-core/src/live-engineer-voice-engine.ts` (remove internal ACC/iRacing spotter computation; subscribe to radar events)
- `packages/live-engineer-core/src/live-engineer-replay.ts` (drive the radar in replay so spotter annotations keep working)
- `packages/backend-core/telemetry/live-pipeline.ts` (instantiate, feed, reset, attach `context.radar`, publish events)
- `packages/shared/telemetry/live/contracts.ts` (`context.radar` type + validator acceptance)
- `packages/event-pipeline` source union if `"proximity-radar"` must be registered

Non-goals: UI, new telemetry semantics, voice phrase changes.

## Tasks

1. `ProximityRadar.feed(frame: LiveResolvedSemanticFrame, sessionTimeMs)` → `{ radar: LiveRadarData | null; events: SpotterEventV1[] }`. Move the ACC position logic and iRacing native logic out of the voice engine; generalise positions to every game whose schema resolves competitor positions + player index (F1 25, ACC, AC Evo).
2. Heading from player movement (contract). Project opponents into forward/right; build `cars`, `left`, `right`.
3. Feed `SpotterTracker` with pre-aligned coordinates (`player` at origin, rotation 0) so its timing rules are reused unchanged.
4. Pipeline: feed after the trigger batch publish; set `frame.context.radar`; `publishTransient("proximity-radar", "spotter-events", …)`; reset on session reset.
5. Voice engine: subscribe in `attachEventPipeline`, call existing `emitSpotterEvents`; delete `processACCSpotter`, `processIRacingSpotter`, `spotter`, `accSpotterCars`.
6. Replay: run `ProximityRadar` beside the engine and forward events directly (no bus).

## Edge cases

|Case|Handling|AC|
|---|---|---|
|No heading yet (first frames, stationary)|`state: "waiting"`, no events|B-3|
|Player index missing/out of range|`state: "waiting"`|B-3|
|NaN/non-finite opponent coords|skip opponent|B-2|
|ACC disconnected cars / opponentSource unavailable|exclude / reset tracker (existing behaviour)|B-5|
|Session or timeline change|reset heading + tracker|B-5|
|>16 cars in range|keep nearest 16|B-2|
|iRacing code 0 / unknown|`waiting`, tracker reset (existing)|B-4|

## Acceptance

- B-1: car 3 m ahead → `forwardM≈3, rightM≈0`; car physically to the left of travel → `rightM<0`, for travel in +x, −x, +z, −z.
- B-2: out-of-range, player, pace car, non-finite excluded; nearest-first; cap 16.
- B-3: waiting states per table.
- B-4: iRacing codes 1–6 map to left/right counts; `cars` empty.
- B-5: Existing `spotter-tracker.test.ts` and voice-engine spotter tests pass unchanged in assertion (callouts identical for the same inputs).
- B-6: `context.radar` appears on published frames; FM 2023 → absent.

## Verification

- Unit: `bun test packages/live-engineer-core/test/unit/proximity-radar.test.ts packages/live-engineer-core/test/spotter-tracker.test.ts packages/live-engineer-core/test/unit/live-engineer-voice-engine.test.ts --timeout 60000`.
- E2E: recorded ACC fixture replay through the pipeline (existing replay/recording harness) asserting `context.radar` present with cars and spotter callouts emitted; covered by shared IA-1, IA-3.
- `bun run typecheck`.
