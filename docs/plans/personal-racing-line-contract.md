# Personal racing line contract

Status: agreed; implemented.

Plans: [Backend](personal-racing-line-backend-plan.md), [UI](personal-racing-line-ui-plan.md).

## Outcome

For a game, track and car, RaceIQ fits the car's grip envelope from the driver's own laps, generates a minimum-curvature racing line inside the track boundaries, and profiles it with that envelope. Analyse shows the line on the track map, a target speed trace, and per-corner brake point, minimum speed and full-throttle deltas for the open lap. The first release covers ACC, AC Evo and Forza Motorsport (`acc`, `ac-evo`, `fm-2023`).

Spike evidence (seeded fixtures, not committed): ACC Brands Hatch fits a saturated envelope and finds 9 corner complexes, with a driven-line median offset of 2.1 m. AC Evo Brands Hatch works on track-limit-invalid laps. FM track 5 boundaries align (median 2.0 m) but the fit fails: the FM slip angle is normalized rather than in radians, no braking sample reaches full pedal, and the acceleration channels spike to about 38 m/s².

## Identity and scope

- Key: `(gameId, trackId, carId)`. `gameId` travels in the `X-Game-Id` header. Profiles are not part of the key, matching the existing Analyse lap queries.
- Basis laps: laps for the key from `selectCleanLaps`, plus laps invalidated only for track limits (D1). Out-laps, in-laps, incomplete laps and pit laps are never used. Within every basis lap, frames with wheels outside the track (D4) are excluded from the envelope fit and from R3.
- Basis scope: the first of these that keeps at least 2 laps after the pace cut (R6) sets `basis.scope`:
  1. `tune`: laps stamped with the tune currently assigned to the game, car and track.
  2. `setup`: laps that carry the same recorded game setup as the newest lap with one.
  3. `car`: every eligible lap for the key, whatever its tune or setup.
- The fastest 10 laps left in the chosen scope are the basis. Fewer than 2 in the `car` scope returns `insufficient-data/too-few-laps`.
- Coordinates: track map coordinates exactly as `getTrackBoundariesById` returns them for the game. These are the same space as telemetry `PositionX`/`PositionZ`.
- Units: SI on the wire (m, m/s, m/s², s). The client formats them for display.

## Operations

### `GET /api/racing-line?trackId=<id>&carId=<id>`

Header `X-Game-Id`. Returns `PersonalRacingLine`, discriminated by `status`:

| `status` | Extra fields | Meaning |
| --- | --- | --- |
| `ready` | `line`, `corners`, `envelope`, `generator`, `predictedLapTime`, `basis` | Current for the basis lap set. |
| `computing` | `retryAfterMs: number` | A job is queued or running for the current lap set. Poll again after the delay. |
| `insufficient-data` | `reason: "too-few-laps" \| "no-saturated-lateral" \| "no-saturated-braking" \| "no-drive"`, `envelope?` | Not enough at-the-limit driving. `envelope` is present when one was fitted, so the UI can show what is missing. |
| `unavailable` | `reason: "unsupported-game" \| "no-track-boundaries" \| "coordinate-mismatch"` | Cannot be produced for this key. |

`line`:

| Field | Type | Meaning |
| --- | --- | --- |
| `points` | `[x: number, z: number][]` | Closed loop, about 3 m spacing, no duplicate closing point. |
| `distance` | `number[]` | Metres from `points[0]`, same length as `points`. |
| `speed` | `number[]` | Target speed, m/s. |
| `phase` | `("brake" \| "corner" \| "throttle" \| "full")[]` | `brake` between a brake point and its apex, `corner` at the apex, `throttle` from the apex to the full-throttle point, `full` otherwise. |
| `length` | `number` | Loop length in metres. |

`corners[]`, ordered from `points[0]`:

| Field | Type | Meaning |
| --- | --- | --- |
| `index` | `number` | 1-based order. |
| `segmentKey` | `string \| null` | Curated segment key (`t1`, `t10-11`) containing the apex. `null` when the track has no curated segments. |
| `brakeAt`, `apexAt`, `fullThrottleAt` | `number` | Distance along `line`, in metres. |
| `entrySpeed`, `apexSpeed` | `number` | m/s. |
| `apexLateral` | `number` | Cornering limit the speed profile used at `apexSpeed`, m/s². |
| `entryBraking` | `number` | Braking limit the speed profile used at `entrySpeed`, m/s². |
| `confidence` | `"high" \| "low"` | `low` when fewer than 2 basis laps pass the corner (target brake point to target full-throttle point) with no off-track or pit frame, or when the second-fastest such pass beats the line's time there by more than the larger of 0.05 s and 2%. A single slow or single fast pass never changes it. |

`envelope`:

| Field | Type | Meaning |
| --- | --- | --- |
| `binWidth` | `number` | m/s. |
| `bins[]` | `{ speed, samples, lateral?, lateralSource?, braking?, brakingSource?, drive?, combined? }` | Accelerations in m/s². `*Source` is `"saturated"` (the tyres were past peak, so the value is the car's limit) or `"demonstrated"` (the most the driver used, a lower bound). |
| `lateralSlipKnee?` | `number` | Lateral slip angle in degrees where cornering grip stops rising; samples at or past it count as `saturated`. Present only for games that report slip angle in radians. |
| `topSpeed` | `number` | Fastest speed in the basis laps, m/s. |

`generator`: every input the line generator applied beyond the track geometry, so the UI can show the car profile behind the suggestion.

| Field | Type | Meaning |
| --- | --- | --- |
| `limits[]` | `{ speed, lateral, braking, drive }` | The effective limits the speed profile used at each `envelope.bins[].speed`, in m/s²: lateral and braking are the saturated curve raised to the demonstrated one, and drive is 0 at or above `topSpeed`. |
| `margin` | `number` | Clearance the line keeps from each track edge, m. |
| `spacing` | `number` | Distance between solver stations, m. |
| `frames` | `{ used: number, offTrack: number }` | Basis-lap frames used by the envelope fit, and frames excluded for wheels off track. |

`basis`: `{ lapIds: number[], lapSetHash: string, algorithmVersion: number, computedAt: string, scope: "tune" | "setup" | "car" }`. `lapSetHash` covers the scope as well as the laps.

### `GET /api/laps/:id/racing-line`

Header `X-Game-Id`. Compares one lap with the personal line for that lap's key.

- When the line is not `ready`, the response carries the same `status` and reason.
- When it is ready, the response is `status: "ready"` plus:

| Field | Type | Meaning |
| --- | --- | --- |
| `basisLapSetHash` | `string` | Which line was compared against. |
| `offset` | `{ median: number, p95: number }` | Driven distance from the line, in metres. |
| `distance` | `number[]` | Distance along the line for every telemetry frame of the lap, so charts can align on distance. |
| `corners[]` | `{ index, brakeAt: number \| null, apexSpeed: number \| null, fullThrottleAt: number \| null, brakeDelta: number \| null, apexSpeedDelta: number \| null, fullThrottleDelta: number \| null, timeDelta: number \| null, wheelsOut: 0 \| 1 \| 2 \| 3 \| 4 }` | The driver's values. Deltas are the driver's value minus the target: positive brake or throttle delta means later, positive speed delta means faster. `null` when the driver did not brake, or did not reach full throttle, inside the corner window. `timeDelta` is the driver's time from the target brake point to the target full-throttle point minus the line's, in seconds: positive means time lost; `null` when the lap does not cover that stretch in one pass. `wheelsOut` is the most wheels outside the track at any frame in the corner window. |
| `excursions[]` | `{ startDistance: number, endDistance: number, startFrame: number, endFrame: number, maxWheelsOut: 1 \| 2 \| 3 \| 4 }` | Runs of at least 3 frames with one or more wheels outside the track edges, in lap order. |

### Errors

- `400`: missing or invalid `trackId`/`carId`/`X-Game-Id`.
- `404`: unknown lap id.
- `409`: lap belongs to a different game than `X-Game-Id`.
- `500`: the build for this key failed. Requests answer `500` while the key is in its 30 s failure cooldown, so clients stop polling; the first request after the cooldown re-enqueues the build and answers `computing`.

Expected non-results are never errors; they are statuses.

## Rules

- R1: a line is never produced from a `demonstrated`-only lateral or braking curve. Saturated bins define the limit; demonstrated bins may only raise it.
- R2: the profile never exceeds `envelope.topSpeed`.
- R3: `coordinate-mismatch` is returned when the median offset from the generated line, across all basis laps, exceeds 8 m.
- R4: a new basis-eligible lap for the key changes `lapSetHash`. The next request returns `computing` until the recompute finishes. The previous line is never served under the new hash.
- R5: `algorithmVersion` bumps invalidate every cached line.
- R6: a lap slower than 107% of the reference lap of its scope is never a basis lap. The reference is the fastest clean lap in the scope; when that lap is itself more than 7% slower than the fastest eligible lap, or no lap is clean, the fastest eligible lap is the reference. A lap that R6 rejects does not change `lapSetHash`.
- R7: `predictedLapTime` is never above the predicted time of the track-map default line for the same limits.

## Example

```json
{ "status": "ready", "predictedLapTime": 87.07, "line": { "points": [[412.0, -1746.8]], "distance": [0], "speed": [62.1], "phase": ["full"], "length": 3906.4 }, "corners": [{ "index": 1, "segmentKey": "t1", "brakeAt": 123, "apexAt": 251, "fullThrottleAt": 375, "entrySpeed": 64.2, "apexSpeed": 42.2, "apexLateral": 19.5, "entryBraking": 16.5 }], "envelope": { "binWidth": 5, "topSpeed": 67.5, "bins": [{ "speed": 32.5, "samples": 1541, "lateral": 19.5, "lateralSource": "saturated", "braking": 16.5, "brakingSource": "saturated", "drive": 5.2, "combined": 20.8 }] }, "generator": { "limits": [{ "speed": 32.5, "lateral": 19.5, "braking": 16.5, "drive": 5.2 }], "margin": 1.2, "spacing": 3, "frames": { "used": 18240, "offTrack": 312 } }, "basis": { "lapIds": [1, 2], "lapSetHash": "3f2a", "algorithmVersion": 1, "computedAt": "2026-12-11T11:00:00Z" } }
```

## Decisions

- D1 (agreed): laps invalidated only for track limits stay eligible as basis laps, with their off-track frames removed per D4. The only seeded AC Evo laps are track-limit invalid.
- D4: a wheel is outside the track when its contact point lies beyond the left or right edge of the cross-section nearest the car. The geometry (rule W1) is owned by the [wheels off track insight plan](wheels-off-track-insight-plan.md), which ships first as a static insight.
  - Wheel positions come from `PositionX`/`PositionZ` and `Yaw`, with forward = `(sin Yaw, cos Yaw)`. This was checked against the direction of travel for ACC, AC Evo and FM (cosine 0.94–1.00).
  - Offsets are ±1.35 m along and ±0.8 m across the car, unless car dimensions are known.
  - Frames with 2 or more wheels out, padded by 0.5 s each side, are excluded from fitting. Kerbs and grass change grip, and two wheels over the line is still legal racing.
  - Spike agreement: on both track-limit-invalid AC Evo laps, the native invalid frame (205, 361) falls inside a detected 4-wheel excursion (168–468, 348–429). The clean ACC and FM laps showed no excursions mid-lap.
- D2: every game with world-space telemetry is supported: `acc`, `ac-evo`, `fm-2023`, `f1-2025`, `ams2` and `lmu`. `iracing` reports lap distance rather than world positions and returns `unavailable/unsupported-game`. A track without bundled or installed boundaries returns `unavailable/no-track-boundaries`.
- D3: saturation is read from telemetry semantics, not from game ids in the fitting code. `tires.tire-slip-angle` (rad) uses the data-driven knee of the slip/lateral curve. `tires.normalized-tire-slip-angle` and `tires.tire-combined-slip` (ratio) are saturated at `|value| ≥ 1`. Braking is saturated at full pedal, a locked wheel, or combined slip ≥ 1.

## Integration acceptance criteria

- IC1: for each of ACC, AC Evo and FM seeded fixtures, `GET /api/racing-line` reaches `ready` from `computing` without a restart, and `line.points` lies inside the track boundaries with the car margin.
- IC2: `GET /api/laps/:id/racing-line` for a basis lap returns one `corners[]` entry per line corner, with deltas consistent with the stated sign convention.
- IC3: an unsupported game returns `unavailable/unsupported-game`. A key with too few laps returns `insufficient-data/too-few-laps`.
- IC4: importing an additional eligible lap moves the next response to `computing` and then `ready` with a new `lapSetHash`.
- IC6: adding a lap more than 7% slower than the reference leaves the response `ready` with the same `lapSetHash` and `lapIds`.
- IC7: assigning a tune and stamping two on-pace laps with it moves the response to `computing` and then `ready` with `basis.scope` `tune` and a new `lapSetHash`; with one stamped lap the scope stays `car`.
- IC8: every `corners[]` entry of a ready line carries `confidence`.
- IC5: the Analyse track map, speed chart and corner table for the open lap render from these two responses alone.
