# Practice overlay widgets: backend plan

Contract: [practice overlays contract](practice-overlays-contract.md).

## Scope

- `packages/backend-core/live-strategy/input-markers.ts`: pure marker extraction (`extractInputMarkers(packets, lapDistStart)`) and live lookup.
- `packages/backend-core/live-strategy/input-marker-tracker.ts`: `InputMarkerTracker` holding the three references; `reset`, `onLapComplete`, `feed(packet, lapDistanceM, trackLength)`.
- `packages/backend-core/telemetry/live-pipeline.ts`: wire reset / lap complete / feed; pass the result through broadcast.
- Broadcast path (`packages/game-sdk/src/telemetry/pipeline-ports.ts`, `packages/backend-core/runtime/websocket-manager.ts`, frame encoder): carry `inputMarkers` into `frame.context`.
- History load for `all-time-best`: reuse `getLaps`/`getLapById` like `pit-tracker.ts` `seedFromHistory`, or a dedicated query in `packages/db` if `getLaps` cannot reach the fastest lap.
- Tests: `packages/backend-core/test/live-strategy/input-markers.test.ts` (or the repo's existing live-strategy test location) and a pipeline test on a recording fixture.

Non-goals: client widgets; persistence of markers; audio cues.

## Acceptance criteria

- BB1: extraction rules match the contract (threshold edges, 1.0 s off-brake gate, 30 km/h floor, 100 m merge, one pickup per zone, none when the next onset comes first).
- BB2: `nextBrake`/`nextThrottle` wrap across the line; `distanceToM` ≥ 0.
- BB3: `lastBrake`/`lastThrottle` resolve 150 m past a marker using the ±150 m match; cleared at lap start.
- BB4: references reset on game/track/car change; `all-time-best` loads from history without blocking the packet path, and is replaced by a faster live lap.
- BB5: `available` false and references null when the game's catalog maps no lap distance, brake or throttle; a lap without braking keeps `available` true.
- BB6: frames carry `context.inputMarkers`; existing context fields unchanged.

## Edge cases

| Case | Handling |
| --- | --- |
| Pit lap / outlap as `last` | allowed (last means last); pit-classified laps excluded per contract |
| Lap shorter than 50 % of track length | not used as any reference |
| Mid-lap join | live results null until a full marker window passes |
| History lap without telemetry | skip to next fastest; none → `null` |

## Verification

Targeted `bun test` on the new test files plus existing live-pipeline and sector-tracker tests; the shared E2E in the [UI plan](practice-overlays-ui-plan.md#end-to-end).
