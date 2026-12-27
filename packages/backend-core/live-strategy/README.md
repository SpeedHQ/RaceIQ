# Live strategy

## Purpose

Computes live sector timing and pit-strategy estimates from normalized telemetry. Trackers keep session-local state and return display-ready data; telemetry orchestration owns lifecycle calls and broadcasting.

## Structure

- `sector-tracker.ts` resolves curated or game-native sector layouts, tracks sector transitions, and compares live pace with the fastest valid reference lap.
- `pit-tracker.ts` estimates fuel range and tire life from bounded lap histories and optional distance-based wear curves.
- `input-markers.ts` and `input-marker-tracker.ts` extract brake-onset and throttle-pickup markers from completed laps (last, session best, stored all-time best) and publish the next marker and last result per reference as `frame.context.inputMarkers`. The all-time best loads in the background at session start and is ignored if the session reset again before it finishes.
- `gap-lap-history.ts` reads every car into one shape per game and keeps the gap to each at the player's last 10 start/finish crossings, with pit visits, cautions and validity. `catch-estimate.ts` turns those into laps to catch.
- `segment-lap-history.ts` keeps section times of the last five clean laps and the session best. Times from `segment-tracker.ts` stay pending until the lap detector confirms the lap.
- `rival-section-history.ts` times every car through the track's segments and keeps complete laps without pit visits, cautions or data gaps. `player-path.ts` finds a rival's place on the lap from coordinates, using the path the player has driven, for ACC and AC Evo.
- `race-lap-history.ts` keeps positions and pit visits per lap, race events, and where recording began.
- `tracker-math.ts` contains shared rolling-window, interpolation, threshold, and sector-boundary operations.

## Boundaries and invariants

- `packages/backend-core/telemetry` owns packet ordering, session reset order, valid-lap callbacks, and WebSocket publication. Trackers must not reorder or persist packets.
- Sector layouts come from `packages/backend-core/tracks` or the active game adapter. Native layouts and authoritative track lengths remain authoritative; ACC sector transitions use its native sector index.
- Pit history seeding reads laps through `packages/backend-core/db`, but the active game policy decides whether fuel and tire histories are comparable. Estimates preserve five-lap fuel, three-lap tire, three-curve wear, and existing outlier windows.
- The lap histories are read through `LiveTelemetryPipeline.sessionHistory`. They work at lap crossings and events; between crossings, cars are read at most twice a second. They restart with the session, car or track, but not when a recording is split.
- Lap boundaries, teleport recovery, threshold rounding, and unavailable-value sentinels are observable behavior. Keep reset and fallback semantics unchanged.

## Live Engineer boundary

Live Engineer domain logic is owned by `@raceiq/live-engineer` in `packages/live-engineer/src`; shared wire contracts remain in `packages/shared`, telemetry projection remains in `packages/telemetry-core`, and server telemetry orchestration owns lifecycle and publication. Browser clients own Radio switches, queueing, preemption, playback, and volume. See [Live Voice Engineer Engine](../../docs/architecture/live-voice-engine.md) and [Opponent Callout Capabilities and Phasing](../../docs/architecture/decisions/opponent-callout-capabilities-and-phasing.md) for behavior and accepted capability status.

Opponent pace is implemented and production-supported for F1 25, ACC, and iRacing when the release flag is on (development and CI builds on, release binaries off; flags live in `@raceiq/shared/platform/runtime/feature-flags`). Spotter is implemented and production-supported for ACC and iRacing only; F1 25 geometry detection is implemented but not production-enabled. ACCB raw capture and diagnostic replay reconstruction are implemented and fixture-tested, but accepted native persisted-replay support remains unavailable pending a real ACC capture and human audio acceptance. Old ACCP/ACCTEST remains player-only. AC Evo and FM opponent callouts remain unavailable without complete source-backed competitor feeds.

Capture runs independently of those voice gates. ACC source loss clears competitor arrays and detector baselines without fabricating a spotter clearance. Replay keeps per-frame source status, resolver quality, and historical values; iRacing pace uses one aligned joined roster rather than mixing sparse identities with raw SDK arrays.

## Testing

Focused coverage lives in `packages/backend-core/test/unit/live-strategy/sector-tracker.test.ts` and `apps/backend/test/live-strategy/pit-tracker.test.ts`. Use their test seams for deterministic tracker state, and cover boundary packets, reference interpolation, rolling histories, outlier rejection, and reset transitions when behavior changes. Live Engineer domain tests live in `packages/live-engineer/test`.

The pipeline skips Race Engineer work while its callouts are off, unless an AI provider for questions is chosen: answers need gaps and race events from the whole session.
