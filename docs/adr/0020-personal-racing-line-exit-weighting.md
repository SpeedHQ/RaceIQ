---
status: superseded by [0021](0021-personal-racing-line-lap-time-pick.md)
---
# Solve personal racing lines with exit weighting from the car's grip envelope

A personal racing line should be the fastest line for the driver's own car. A close match with the game's racing line is only a soft target. Pure minimum curvature ignores the car: it gives a fast GT3 car and a slow road car the same line, and it treats every corner alike whether a short or a long straight follows it.

Solve the personal line with the "Exit weighting 0.5" approach:

- Use the straight-road sideways-travel penalty, but leave the first 75 m after a corner exit and the last 25 m before a corner entry unpenalised.
- Add speed-profile costs from the grip envelope fitted to the driver's laps, with `exitGain` 0.5. A corner's bend cost grows with how close the car is to its grip limit there and how many metres of acceleration follow. Corners that lead onto long straights therefore favour the exit.

The approach presets live in `packages/backend-core/racing-line/approaches.ts`, and the personal-line solve uses `PERSONAL_LINE_APPROACH`. The other presets stay available for the comparison report (`bun run tracks:racing-line-report`, built by `packages/backend-core/racing-line/report.ts`) and for future re-evaluation. Bundled track-map racing lines have no car, so they keep the solver's pure minimum-curvature defaults and are not regenerated.

## Evidence

Predicted lap time with each user's fitted car limits, change versus the track-map default in seconds (7 recorded tracks across FM, F1 25, ACC, AC EVO, AMS2 and LMU):

| Approach | Total change |
|---|---|
| Pure min curvature | −0.007 |
| Default + trims | +0.001 |
| **Exit weighting 0.5** | **−0.140** |
| Best score combo (length 0.0003 everywhere + exit 1) | +1.499 |
| Spare-grip length | −0.006 |
| Shortest-path blend | +0.519 |
| Speed² weighting | +9.470 |

An `exitGain` sweep on the GT3 profile across all bundled tracks that ship a game line (`bun run tracks:racing-line-compare --sweep`) gives the lowest summed lap time at 0.5: 13033.3 s at 0, 13028.4 s at 0.25, 13024.9 s at 0.5, 13028.3 s at 0.75, 13031.2 s at 1, 13040.0 s at 1.5 and 13055.3 s at 2. Agreement with the game line barely moves (score 0.876 to 0.879). Exit weighting 0.5 scores 0.8775, compared with 0.8847 for the best-matching approach, which is about 11 s slower in summed lap time.

## Consequences

- The grip envelope is fitted before the line is solved. Status precedence is unchanged: a coordinate mismatch is still reported before insufficient data.
- The differences are small (at most about 0.2 s per lap per track). They come from a quasi-steady speed model, so they rank approaches rather than predict real lap times.
- 0.5 was tuned on the GT3 profile, not per car. One thinly sampled track (FM Brands Hatch, 3 laps) is 0.14 s slower than the track-map default.
- Changing the approach requires a `RACING_LINE_ALGORITHM_VERSION` bump, so that cached lines are re-solved.
