# Experiments pages: shared contract

Shared by the [UI plan](experiments-look-ui-plan.md) and the [backend plan](experiments-look-backend-plan.md). Existing run rules stay as described in the [AC Evo experiments contract](ac-evo-experiments-contract.md) unless this file changes them.

## Terms

- **Test**: one open `experiment_runs` row. It collects laps for a version until the driver ends it.
- **Run**: one trip out of the pits inside a test, numbered 1, 2, 3 per test. In code and data it is an `outing`, because `run` already names the test.

## Outing rules

1. The first lap a test links belongs to outing 1.
2. After at least one lap is linked, entering the pits and leaving them again starts the next outing. A return to the garage, a reset to the pits or a new session with the same car, track and layout also counts as entering the pits.
3. Reaching the lap target does not end the test. Later laps keep counting.
4. An outing without a linked lap leaves no gap in the numbering.
5. Changing the version during a test starts the next outing. Laps already linked keep their version and outing.
6. Laps recorded before this change have no outing. Clients show them in one group without a run number.

## Changed data

`LapMeta` gains `experimentOuting?: number | null`. It is null for laps outside a test and for older laps.

`ExperimentRunView` gains:

| Field | Type | Meaning |
|---|---|---|
| `outing` | `number` | Current outing, 1 or higher |
| `inPits` | `boolean` or `null` | Null when the game does not tell |
| `outings` | `{ number: number; cleanLaps: number; lapCount: number; bestLapSec: number or null }[]` | Outings of this test for its current version, ascending |

`revision` rises when any of them changes. `cleanLaps` stays the total for the version in this test.

## New operation

`GET /api/experiments/:id/versions/:versionId/summary` returns averages over the clean laps of one version:

```json
{
  "versionId": 12,
  "lapIds": [40, 41, 43],
  "bestLapSec": 87.98,
  "averageLapSec": 88.073,
  "sectorAveragesSec": [28.65, 22.418, 37.005],
  "fuelPerLap": 1.98,
  "topSpeedMps": 66.1,
  "corners": {
    "FL": { "wearPerLap": 0.8, "coreTempC": 91, "pressurePsi": 27.1, "peakBrakeTempC": 422 }
  }
}
```

- `corners` always has `FL`, `FR`, `RL` and `RR`. Every number may be `null`. A value the game does not send is `null`, never 0.
- Clean laps are the laps that count for the version today: valid, not excluded, not an in, out or pit lap.
- No clean laps: `lapIds` is empty and every value is `null`. Status is still 200.
- Unknown experiment or version, or a version of another experiment: 404 with the existing error shape.
- Values are metric. The client converts them to the units the user chose.

## Other cars

No new operation. The client reads `competitors` from the live telemetry view. Only ACC and Le Mans Ultimate send positions, and Le Mans Ultimate has no live tests, so ACC is the only game with other cars on the test screen for now.

The pit exit call needs both other car positions and a known pit lane for the track. Without either, the client shows no call. It never shows "Clear" from missing or old data.

## Integration acceptance

- **I1** Three trips out of the pits with the same setup give runs 1, 2 and 3, all counted for one version.
- **I2** Laps after the target still count, and the test stays open until the driver ends it.
- **I3** A restart of RaceIQ keeps run numbers.
- **I4** Laps from before this change still show.
- **I5** The summary matches the laps the version page lists, and missing values show as not available.

One shared scenario covers I1, I2 and I5: replay a recorded ACC session with two pit stops through the real pipeline, then read the run, laps and summary over HTTP. The main session owns it.
