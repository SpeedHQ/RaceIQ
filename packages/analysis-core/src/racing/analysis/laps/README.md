# Lap analysis

Deterministic telemetry analysis owned by `@raceiq/analysis-core`, used by server-side profiling and user-facing lap summaries.

## Modules

- `frame-time.ts` derives per-frame durations from packet timestamps.
- `time-loss.ts` contains conservative, within-event time-loss estimators.
- `driving-style.ts` summarizes continuous driving-style measurements for one lap and aggregates them across laps.
- `physics/vehicle.ts` contains vehicle-dynamics primitives for slip, grip utilization, balance, suspension, and wheel state.
- `insights/analyze.ts` orchestrates the detector pipeline.
- `insights/driving-core.ts` and `insights/driving-advanced.ts` detect driving events.
- `insights/tires.ts`, `insights/suspension.ts`, and `insights/mechanical.ts` detect component-specific conditions.
- `insights/electronics.ts` observes native/inferred driver-aid intervention and F1 DRS/ERS opportunities.
- `insights/types.ts` defines insight contracts and timestamp-based evidence grouping. Unlike display-oriented `frame-time.ts`, invalid or discontinuous intervals contribute zero evidence and split events.
- `track-excursions.ts` counts wheels beyond the track edges per frame from position, yaw and paired boundary edges; `insights/track-limits.ts` turns those runs into the Wheels Off Track insight.

## Runtime boundary

This directory is browser-safe: modules perform no filesystem, database, network, clock, or UI work. They consume normalized `packages/shared/telemetry/types` packets and game capabilities from `packages/shared/games`. Keep presentation and persistence in their respective client and server layers.
Server consumers use `packages/backend-core/lap-analysis/insights.ts` to resolve the per-track `track.racing-line` semantic before entering the analysis-core detector pipeline. The analyzer remains filesystem-free and only uses reference geometry when that semantic reports `source: "track-data"`; unavailable references fall back to telemetry-only evidence.
Lap traction detectors use `calibratedWheelStates`: authoritative per-wheel radii when available, otherwise a sustained clean rolling calibration frozen during traction events. Unknown calibration is not clean grip and cannot train the acceleration reference. F1 speed-derived fallback wheel rotations are not independent traction evidence.

Neutral post-braking, aid, thermal-profile, and exit observations do not establish driver fault or a setup cause. Preserve these distinctions in downstream driver-profile ranking. See [the detector catalog](../../../../../../docs/reference/static-lap-analysis-catalog.md) for source gates, thresholds, and versioning.

Dependency flow is:

`@raceiq/shared` contracts -> `@raceiq/analysis-core` algorithms -> client/server consumers

## Extending analysis

- Put reusable physical calculations in `physics/vehicle.ts`, not in a detector or UI component.
- Add detectors beside the matching signal family, then call them explicitly from `insights/analyze.ts`.
- Build lap-wide context once in `analyzeLap`; pass it into detectors rather than rescanning telemetry independently.
- Keep outputs conservative: `timeLossS` is optional, overlapping losses are not additive, and unavailable measurements are not zero.
- Keep functions deterministic and import explicit leaf modules, for example `@raceiq/analysis-core/racing/analysis/laps/insights/analyze`; do not add a barrel. Capability defaults remain in `@raceiq/shared/racing/analysis/telemetry-capabilities`.
