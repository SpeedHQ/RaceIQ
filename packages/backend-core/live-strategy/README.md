# Live strategy

## Purpose

Computes live sector timing and pit-strategy estimates from normalized telemetry. Trackers keep session-local state and return display-ready data; telemetry orchestration owns lifecycle calls and broadcasting.

## Structure

- `sector-tracker.ts` resolves curated or game-native sector layouts, tracks sector transitions, and compares live pace with the fastest valid reference lap.
- `pit-tracker.ts` estimates fuel range and tire life from bounded lap histories and optional distance-based wear curves.
- `input-markers.ts` and `input-marker-tracker.ts` extract brake-onset and throttle-pickup markers from completed laps (last, session best, stored all-time best) and publish the next marker and last result per reference as `frame.context.inputMarkers`. The all-time best loads in the background at session start and is ignored if the session reset again before it finishes.
- `tracker-math.ts` contains shared rolling-window, interpolation, threshold, and sector-boundary operations.

## Boundaries and invariants

- `packages/backend-core/telemetry` owns packet ordering, session reset order, valid-lap callbacks, and WebSocket publication. Trackers must not reorder or persist packets.
- Sector layouts come from `packages/backend-core/tracks` or the active game adapter. Native layouts and authoritative track lengths remain authoritative; ACC sector transitions use its native sector index.
- Pit history seeding reads laps through `packages/backend-core/db`, but the active game policy decides whether fuel and tire histories are comparable. Estimates preserve five-lap fuel, three-lap tire, three-curve wear, and existing outlier windows.
- Lap boundaries, teleport recovery, threshold rounding, and unavailable-value sentinels are observable behavior. Keep reset and fallback semantics unchanged.

## Testing

Focused coverage lives in `apps/backend/test/live-strategy/sector-tracker.test.ts` and `apps/backend/test/live-strategy/pit-tracker.test.ts`. Use their test seams for deterministic tracker state, and cover boundary packets, reference interpolation, rolling histories, outlier rejection, and reset transitions when behavior changes.
