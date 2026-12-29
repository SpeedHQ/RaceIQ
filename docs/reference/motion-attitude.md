# Motion and attitude coverage

What each game gives RaceIQ for simulating car tilt and motion (pitch, roll, yaw,
suspension, chassis loads), and how Lap Replay turns it into scene rotation.

Source of truth for per-channel availability is the generated
[telemetry compatibility matrix](../../packages/shared/telemetry/catalog/generated/telemetry-catalog-matrix.md);
regenerate with `bun run telemetry:catalog`. This page summarises the motion slice
and records the attitude sign conventions that the matrix does not carry.

## Channel availability

`direct` = native channel, `derived` = computed from native channels,
`—` = game does not provide it.

| Channel | FM 2023 | F1 25 | ACC | AC Evo | iRacing | LMU |
|---|---|---|---|---|---|---|
| `motion.pitch` / `motion.roll` | direct | direct | direct | direct | direct | derived (orientation matrix) |
| `motion.yaw` | direct | derived | direct (`heading`) | derived | derived | derived (orientation matrix) |
| `motion.angular-velocity-{x,y,z}` (rad/s) | direct | normalized | direct | direct | direct (+ 360 Hz `_ST` rates) | direct |
| `motion.acceleration-{x,y,z}` | direct | derived (g-force) | derived (g) | derived (g) | direct / derived | direct |
| `motion.velocity-{x,y,z}` | direct | direct / derived | direct | direct | direct (+ 360 Hz `_ST`) | direct |
| `motion.position-{x,y,z}` | direct | direct / derived | derived (`carCoordinates`) | derived (`car_coordinates`) | — (parser placeholder) | direct |
| `suspension.suspension-travel-m` (per wheel) | direct | normalized (`MotionEx`) | direct | direct | direct (`shockDefl`, + `_ST`) | direct (`suspensionDeflection`) |
| `suspension.norm-suspension-travel` | direct | — | normalized (÷ `suspMax`) | derived | — | — |
| `suspension.shock-vel` | — | — | — | — | direct (+ `_ST`) | — |
| `suspension.ride-height` | — | — | direct | not populated | — | — |
| `suspension.cg-height` | — | direct | direct | direct | — | — |
| `suspension.wheel-load` | — | — | direct | direct | — | — |
| `motion.front-axle-roll-angle` / `rear-axle-roll-angle` | — | direct | — | — | — | — |
| `tires.wheel-force.longitudinal` | — | direct | — | — | — | — |

AMS2 also renders in Lap Replay; it is not yet a column in the compatibility matrix.

## What this supports

- **Rigid-body attitude** (pitch, roll, yaw) is available for every game, so replay
  can tilt the car from recorded data instead of inferring it.
- **World placement** needs position. iRacing does not provide world position,
  so an iRacing car cannot be placed on the track map from its own telemetry.
- **Heave and per-corner body height** need suspension travel. No game reports
  absolute chassis height per corner; FM, iRacing and LMU travel needs a per-car
  static offset that RaceIQ does not have. Only ACC reports ride height.
- **Body bounce** in Lap Replay uses recorded travel in metres: the body moves by
  the mean of each wheel's compression past its lap median, so the car rests at
  its usual height and bounces by the real amount (wheel travel, not chassis
  travel; motion ratios are unknown). Recorded position is the chassis, so the car
  group is lifted by the same compression to keep the wheels on the road while
  the body stays at its recorded height. Opponent laps and laps without recorded
  height skip that lift. Spring color and Live's body bounce still use travel
  scaled to the lap's 2nd–98th percentile (ACC and iRacing use fixed ranges).
  AC Evo has no fixed zero for travel, so each corner's spring and bar colors are
  placed around its parked height: the median over the session's settled frames
  below 0.5 m/s, using only pit-box frames once there are any (a car stopped out on
  track can stand on a slope), stored in `sessions.suspension_idle` (null = never parked, static
  color thresholds).
  AMS2 travel is extension-positive (front travel falls under braking, r = −0.90;
  total travel falls with speed, r = −0.58), so RaceIQ flips it; FM, F1, ACC,
  iRacing and LMU travel rises under braking and with speed.
- **Physics re-simulation is out of reach.** No game streams suspension geometry
  (motion ratios, unsprung mass) or live spring rates; setup spring rates are
  mostly clicks or levels. RaceIQ plays back recorded attitude; it does not
  re-derive it.

Best coverage: ACC and AC Evo (attitude, travel, CG height, wheel load; ACC adds
ride height). F1 25 adds per-axle roll and per-wheel longitudinal force. iRacing
has the richest high-rate data (360 Hz rates and shock velocity) but no position.

## Attitude sign conventions

Telemetry keeps each game's native pitch and roll signs (see
[telemetry semantic rules](semantics.md)). The Lap Replay renderer projects
them into scene space with `SCENE_ATTITUDE_SIGNS` in
`packages/lap-replay/ui/replay-suspension.ts`:

- scene pitch = sign × native pitch; positive scene pitch raises the nose.
- scene roll = sign × native roll; positive scene roll lowers the scene-right side.

| Game | Pitch sign | Roll sign |
|---|---|---|
| FM 2023 | −1 | −1 |
| F1 25 | −1 | +1 |
| ACC | +1 | −1 |
| AC Evo | +1 | +1 |
| iRacing | −1 | −1 |
| LMU | +1 | +1 |
| AMS2 | +1 | +1 |

`SCENE_ATTITUDE_SIGNS` is keyed by every `GameId`, so a new game fails
typecheck until it declares its signs.

### Road and chassis split

Recorded pitch and roll are the chassis in the world: road grade and banking
plus the body moving on its springs. Lap Replay splits them so the wheels
stay on the road:

- **Chassis (body)** = per-lap gains × front-minus-rear and left-minus-right
  suspension heave. The gains are a least-squares fit of high-passed (±0.5 s)
  scene attitude against heave, so grade and banking do not enter them, and
  they absorb unknown motion ratios and each game's wheel-to-scene side
  mapping. Pitch gain is held at or below zero (front compression lowers the
  nose). Laps without four-wheel travel get no body tilt.
- **Road (car group, wheels)** = scene attitude minus chassis, limited to the
  road the scene draws. Pitch follows recorded grade on every lap with
  recorded height (all games except iRacing, which has no world position);
  track edges and opponent cars sit on the height the recorded laps drove.
  Schematic edges share the path's height across the track, so they show no
  banking and road roll stays level; only installed AC EVO and F1 25 scenery
  takes recorded banking. Scenes without height are flat.
- **Ground contact.** The drawn track sits at the recorded position, which is
  the car's frame, not the road. Catalogue car models centre their wheels on
  that frame, so the car group rises by the model's tyre radius and its tire
  trails sit at recorded height, keeping tyres on the drawn track. Each axle's
  trail rises or falls by the local path grade times its distance from the
  centre, matching the wheels on the road-pitched car. Installed AC EVO and
  F1 25 bodies place their wheels from game geometry and are not lifted.

### How the signs were derived

From committed real recordings in `packages/test-fixtures/artifacts/sessions/` (and the iRacing
Daytona dump), parsed through each game's server adapter with the same packet
normalisation the replay store applies (ACC yaw negation), resampled to 20 Hz,
samples above 15 m/s only. Scene heading was checked against travel direction
first (dot product 0.98–1.00 for every game with position).

Pitch: native pitch against road grade (Δy / horizontal distance) and against
front-minus-rear suspension compression (high-pass, ±0.5 s window). Uphill must
raise the nose; front compression must lower it.

Roll: high-pass native roll against left-minus-right suspension compression,
with the wheel-label side resolved in scene space by how compression follows
turn direction, and against scene turn direction. The outside of a turn must go
down. High-pass filtering removes track banking, which otherwise dominates roll
and flips sign between tracks.

| Game | Recording | pitch~grade | HP pitch~F−R compression | HP roll~L−R compression | L−R compression~right turn |
|---|---|---|---|---|---|
| FM 2023 | `fm-2023-with-pitting` | −0.99 | +0.41 | −0.63 | +0.87 |
| FM 2023 | `fm-2023-2026-04-09T21-55-03-186Z` | −0.99 | +0.47 | −0.70 | +0.74 |
| F1 25 | `f1-2025-2026-04-09T21-34-10-190Z` | −0.91 | +0.53 | −0.57 | +0.96 |
| F1 25 | `f1-2025-2026-04-22T11-42-43-029Z` | −0.80 | +0.51 | −0.57 | +0.94 |
| ACC | `acc-2026-04-23T16-42-16-158Z` | +1.00 | −0.35 | +0.56 (±0.15 s) | +0.97 |
| AC Evo | `session-ac-evo-mid-2026-04-21T20-24-34-810Z` | +0.99 | −0.54 | −0.56 | +0.53 |
| AC Evo | `ac-evo-unknown-track-session17` | +1.00 | −0.40 | −0.52 | +0.96 |
| iRacing | `iracing-daytona-am-vantage-gt3-pit` | n/a (no position) | +0.49 | −0.34 | −0.88 |
| AMS2 | `ams2-race-pit-stop` | +0.99 | +0.32¹ | +0.78¹ | +0.96¹ |

¹ Raw travel values. AMS2 travel is extension-positive (front travel falls under
braking, r = −0.90), so flip the compression terms before applying the rules above.

The AC Evo signs match the hand-verified convention that shipped with the
installed AC Evo track scenes. ACC roll has the weakest evidence (one sparse
recording; ±0.5 s high-pass r = +0.36, ±0.15 s r = +0.56); re-check it when a
second ACC sparse capture is available.

## Related surfaces

- The Live/Analyse 3D car (`packages/scene-3d/src/wireframe/SceneRuntime.ts`)
  bounces and tilts its body from suspension travel only (car-local heave, pitch
  and roll), so it does not use these signs.
- `BodyAttitude` (attitude indicator) shows native pitch and roll values
  unchanged.
