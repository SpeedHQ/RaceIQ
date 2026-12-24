---
status: accepted
---
# Pick the personal racing line by predicted lap time, from on-pace laps of one setup

Supersedes [0020](0020-personal-racing-line-exit-weighting.md).

ADR 0020 solved every personal line with one preset, "Exit weighting 0.5". That preset won on summed predicted lap time, but it was the best preset on only one of seven recorded tracks, and the speed model that ranked the presets was 0.4 s to 8 s away from the laps it was fitted on. The line was also fitted on every eligible lap for the car, however slow and whatever the setup.

## Decision

**Basis laps.** A personal line is fitted on the driver's laps for the game, car and track across all sessions, narrowed in two ways:

- Scope: the laps on the tune assigned to the car and track; else the laps that share the recorded game setup of the newest lap that has one; else every eligible lap. A scope is used only when at least two laps survive the pace cut. The line records the scope in `basis.scope`.
- Pace cut: a lap slower than 107% of the reference lap of its scope is dropped. The reference is the fastest clean lap; when no lap is clean, or the fastest clean lap is itself more than 7% behind the fastest eligible lap, the fastest eligible lap is the reference. No lap left returns `insufficient-data/too-few-laps`; one surviving lap builds a line.

**Speed model.** Two changes bring the model to the driver's own pace on the straights:

- Acceleration is the smaller of engine drive and the tyre's spare longitudinal grip. It was engine drive scaled by the friction-ellipse remainder, which slowed a power-limited car in every bend it could take flat.
- The drive limit of a speed bin is the second-highest per-lap median instead of the median of all laps pooled. Laps in different power states (DRS open or closed) no longer average out, and one unrepeated fast lap cannot raise the limit.

**Line.** The solve fits the envelope, solves three candidates (track-map default, exit weighting 0.5, spare-grip length) and keeps the one with the lowest predicted lap time, so the result is never slower in the model than the track-map default. It then tries exit gains 0, 0.5, 1 and 2 on the corners with the longest acceleration zones, and keeps a change only when it improves the predicted lap time by more than 0.005 s. At most 12 extra solves are spent, which keeps the whole build under 2 s.

**Corner confidence.** Each corner target carries `confidence`. It is `low` when fewer than two basis laps pass the corner cleanly, or when the second-fastest clean pass beats the line's time through the corner by more than the larger of 0.05 s and 2%. Slow passes never count, and one unrepeated fast pass never counts.

`RACING_LINE_ALGORITHM_VERSION` is 5.

## Evidence

Predicted lap time in seconds on the recorded laps in the development database (`bun run tracks:racing-line-report`, which now fits each car on the same basis laps the app picks):

| Track and car | Fastest basis lap | Track-map default | Exit weighting 0.5 | Spare-grip length | Personal line | Build time |
|---|---|---|---|---|---|---|
| LMU Bahrain Outer, McLaren 720S GT3 Evo | 76.145 | 76.184 | 75.954 | 76.088 | 75.954 | 0.76 s |
| F1 25 Mexico City | 79.328 | 77.642 | 77.644 | 77.632 | 77.564 | 1.44 s |
| AC EVO Brands Hatch GP, Porsche 992 GT3 R | 98.706 | 85.165 | 85.055 | 85.082 | 85.055 | 1.07 s |
| FM Road America East | 51.287 | 46.539 | 46.437 | 46.843 | 46.437 | 0.64 s |

Under ADR 0020 the same model predicted 84.24 s on LMU, against two recorded laps of 76.15 s, and 79.74 s on F1 25, slower than the driver's best lap. Of the 8.3 s LMU change, 6.7 s came from the report fitting on a pit-limiter out-lap that the app never used.

ACC Brands Hatch GP, AMS2 Brands Hatch Indy and FM Brands Hatch have fewer than two basis laps after the pace cut and get no personal line.

An `exitGain` sweep on the GT3 profile across all bundled tracks that ship a game line (`bun run tracks:racing-line-compare --sweep --weights 0.0005 --lengths 250 --skip-after-exit 75 --skip-before-entry 25 --exit-gains 0,0.25,0.5,0.75,1,1.5,2`) gives summed lap times of 12757.7 s at 0, 12750.6 s at 0.25, 12745.0 s at 0.5, 12744.0 s at 0.75, 12742.9 s at 1, 12748.0 s at 1.5 and 12753.8 s at 2. The minimum moved from 0.5 to 1 with the new speed model, but 0.5 to 1 differ by 2.1 s over the whole set, so 0.5 stays the starting candidate and the per-corner step tries 1.

## Consequences

- Per-corner grip calibration was considered and rejected. Drivers already corner at the fitted lateral limit; a trial that raised limits per corner made the F1 25 prediction worse.
- The model is still quasi-steady. It ranks lines for one car; on three of four tracks it predicts a lap 1.8 s to 13.7 s faster than the driver's best, which is the time the line says is available, not a measured lap.
- The 107% cutoff was set on thin data: 9 car and track pairs. On-pace laps there sit within 2.1% of the best and slow laps start at 5.2%; 107% was chosen so that a driver with two laps 6.9% apart still gets a line.
- The pace cut does not detect a wet or damaged lap driven at a similar pace, and the `car` scope mixes setups, tyre compounds and laps from older game physics.
- Only F1 25 records a game setup, and a tune is known only when the driver assigns one, so most lines use the `car` scope today.
- The car margin stays 1.2 m. One recorded driver (LMU) runs up to 0.74 m past the track edge, which the line will not copy.
- The exit-gain step refines at most four corners per build. Raising the cap from 12 to 40 solves gained a further 0.2 s on F1 25 but took 3.7 s.
- Changing the candidates, the cutoff, the drive estimator or the speed model requires a `RACING_LINE_ALGORITHM_VERSION` bump, so that cached lines are re-solved.
