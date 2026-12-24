# Practice overlay widgets contract

Status: agreed. Extends the [game overlays contract](game-overlays-contract.md) and the [overlay presets contract](overlay-presets-contract.md).

Plans: [Backend](practice-overlays-backend-plan.md), [UI](practice-overlays-ui-plan.md).

## Outcome

Three new overlay widgets:

| Widget id | Title | Shows | Default size |
| --- | --- | --- | --- |
| `brakepoints` | Brake points | Countdown to the reference lap's next braking point, its entry speed and peak brake; after each corner how much earlier/later and faster/slower you braked | 420 × 160 |
| `throttlepoints` | Throttle pickup | Countdown to the reference lap's next throttle pickup, its pickup and minimum speed; after each corner how much earlier/later you picked up the throttle | 420 × 160 |
| `pit` | Pit estimate | Laps until pit, pit lap, fuel or tyre limit, fuel laps left and use per lap, worst tyre laps to cliff and dead, estimate source | 420 × 200 |

`brakepoints` and `throttlepoints` take a per-widget reference lap (default `last`): last lap, session best, or all-time best for this game, track and car. `pit` uses the existing `frame.context.pit` (`LivePitData`) only; no backend change.

## Types

Source of truth:

- `packages/shared/racing/live/input-markers.ts`: `InputMarkerReference`, `BrakeMarker`, `ThrottleMarker`, `UpcomingMarker`, `MarkerResult`, `InputMarkerReferenceState`, `LiveInputMarkers`.
- `packages/shared/overlays/layout.ts`: widget ids and sizes; `OverlayPlacement.reference?: InputMarkerReference`, valid only when `isInputMarkerWidget(widget)`; any other combination is an invalid placement (strict parse rejects the layout, lenient read drops the placement).
- `packages/shared/telemetry/live/contracts.ts`: `frame.context.inputMarkers?: LiveInputMarkers`.

Units: distances in metres, speeds in m/s, brake as a 0..1 fraction. Widgets convert to the layout `unit`.

## Server behaviour (`frame.context.inputMarkers`)

Published on every live telemetry frame once the session has a game, track and car.

### Marker extraction (per reference lap)

Packet inputs `Brake` and `Accel` are 0..255; divide by 255. Lap distance is distance from the lap start as `SectorTracker` computes it.

- **Brake onset**: brake reaches ≥ 0.10 after brake stayed < 0.05 for ≥ 1.0 s of lap time, at speed ≥ 30 km/h (8.33 m/s). The braking zone ends when brake stays < 0.05 for ≥ 0.3 s. `entrySpeedMps` = speed at onset, `peakBrake` = max brake in the zone, `minSpeedMps` = min speed from onset to the throttle pickup (or zone end when none).
- **Throttle pickup**: the first point after a braking zone's onset, and after brake < 0.05, where throttle ≥ 0.20 and stays ≥ 0.20 for ≥ 0.3 s. At most one per braking zone; none if the next brake onset comes first. `pickupSpeedMps` = speed at that point.
- Markers closer than 100 m to the previous marker of the same kind are merged into the first one (trail-brake re-presses).

### References

- `last`: the last completed lap (valid or not, pace or not, excluding pit-in/out laps when the classification marks them).
- `session-best`: fastest valid pace lap of the current session (the lap `SectorTracker.updateRefLap` accepts).
- `all-time-best`: fastest valid pace lap stored for the same game, track identity and car identity, loaded once per session start/reset in the background, replaced when a faster valid live lap completes.
- A reference with no lap yet is `null`. All references reset when the session's game, track or car changes.

### Live state per reference

- `nextBrake` / `nextThrottle`: the first marker whose `lapDistanceM` is ahead of the car's lap distance; after the last marker of the lap, the first marker of the lap, with `distanceToM` wrapping through the track length. `null` when the reference has no markers of that kind.
- `lastBrake` / `lastThrottle`: set when the car passes a reference marker by 150 m: the live lap's own onset (pickup) nearest to that marker within ±150 m gives `deltaM = live − reference` and `deltaSpeedMps = live − reference`. `null` when no live onset matched; kept until the next marker resolves; cleared at lap start.
- `available` is `false` (and every reference `null`) when the telemetry catalog maps no lap distance, brake or throttle channel for the game. It reflects declared capability, not observed input: a lap without braking (an oval) stays `available` and becomes a reference with no brake points. While lap position or track length is not known yet, `available` stays `true` and references are `null`.

Per frame cost: O(log n) lookup per reference; marker extraction runs once per completed lap.

## Widget behaviour

- `brakepoints` / `throttlepoints` read `frame.context.inputMarkers.references[placement.reference ?? "last"]`.
  - `unsupported` when `available` is false; `waiting` while the chosen reference is `null`.
  - Countdown cue visible when `distanceToM ≤ 300`; otherwise shows next marker distance as plain text.
  - Result tag colours: braking later or pickup earlier with equal-or-higher speed = good (success colour); the opposite = danger.
  - The selected reference is shown as a small label (Last lap / Session best / All-time best).
- `pit`: `waiting` until `frame.context.pit` exists; hides fields the game does not support (null values) instead of guessing.
- OBS widget URL: `/overlay?widget=brakepoints&reference=<last|session-best|all-time-best>`; unknown value renders `last`.
- Desktop layout editors (`OverlayLayoutEditor`, `OverlayEditToolbar`) offer a reference select for `brakepoints` and `throttlepoints` placements.
- Starter presets: Practice adds `brakepoints` and `throttlepoints`; Race adds `pit`.

## Integration acceptance criteria

- PW1: replaying a recording, `brakepoints` with `last` shows a countdown before each braking zone of the previous lap and a result tag after it.
- PW2: switching a placement's reference to `session-best` or `all-time-best` saves through `PUT /api/overlays/layout` and the widget reads that reference.
- PW3: a game without lap distance or inputs shows `unsupported` with no fabricated values.
- PW4: `pit` shows laps until pit and the limiting factor from `frame.context.pit`; `waiting` without it.
- PW5: invalid `reference` (wrong value, or on a non-marker widget) is rejected by `PUT /api/overlays/layout` with `400 invalid-layout`.
