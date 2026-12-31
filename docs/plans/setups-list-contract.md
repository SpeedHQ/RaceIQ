# Setups list: contract

Shared by the [UI plan](setups-list-ui-plan.md) and the [backend plan](setups-list-backend-plan.md).

## Data

`GET /api/tunes` keeps its query, auth, errors, row order and existing fields, including `bestLapTime`. Every returned tune gains:

```ts
lapStats: {
  lapCount: number;            // every lap linked to the tune, valid or not
  tracks: {
    trackId: string;
    lapCount: number;          // laps linked to the tune on this track
    bestLapTime: number | null; // seconds; null when no lap here is eligible
    sectorTimes: number[] | null; // seconds, sectors of that same best lap; null when not recorded
  }[];                         // most laps first, then trackId ascending
}
```

- Only laps whose session has the tune's game and car count. A tune made for one track only counts laps on that track.
- `bestLapTime` uses the same rule as the existing field: valid, `paceLapCondition()`, longer than zero. Equal times: the lowest lap id.
- `lapCount` is the sum of `tracks[].lapCount`. Laps of a session without a track are left out.
- A tune without laps returns `{ lapCount: 0, tracks: [] }`, never a missing field.
- `sectorTimes` is passed on as stored, in any length. The UI never assumes three sectors.

Example: `{ "lapCount": 11, "tracks": [{ "trackId": "860", "lapCount": 7, "bestLapTime": 87.94, "sectorTimes": [28.116, 22.871, 36.953] }, { "trackId": "530", "lapCount": 4, "bestLapTime": null, "sectorTimes": null }] }`

## Where laps cannot be linked

Community setups of Forza and Assetto Corsa EVO have no tune row until cloned: the UI shows "No laps yet". F1 25, ACC and LMU setups are not tunes, so a lap can never be linked: the UI shows no lap information there rather than a wrong zero.

## Integration acceptance

- I1: a tune with laps on two tracks shows the summed count in the list and one line per track in the details, with the stored sector times.
- I2: a tune without laps shows "No laps yet".

I1 and I2 run against the real server and a seeded database after both sides are done. The main session owns that check.
