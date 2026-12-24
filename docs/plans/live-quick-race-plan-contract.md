# Live quick race plan — shared contract

Plans: [backend](live-quick-race-plan-backend-plan.md) · [UI](live-quick-race-plan-ui-plan.md)

## Problem

From the live dashboard a driver could not generate a race plan: the generator only accepted sealed
stints, invalid (track-limit) laps contributed no fuel or tire rates, and the UI said only
"No suitable recorded evidence" without saying what was missing.

## `GET /api/race-plans/generation-evidence`

Query (strict):

| Field | Type | Required | Meaning |
|---|---|---|---|
| `gameId` | `GameId` | yes | |
| `carId` | string 1–200 | yes | |
| `trackId` | string 1–200 | yes | |
| `weather` | `any` \| `dry` \| `wet` | yes | |
| `sessionId` | positive integer string | no | Live session. Its in-progress (`active`) local-player stint becomes eligible evidence once it has usable measured rates, even while its live capture is unsealed. |

Response `200` (strict):

```ts
{
  baseline: RacePlanBaseline | null;            // unchanged shape; sources MAY include one `active` stint
  readiness: {
    sessionsConsidered: number;                 // owned sessions for game/car/track (max 5 newest + live)
    stintsConsidered: number;                   // local-player stints in those sessions
    completedLaps: number;                      // laps across considered stints
    fuelLaps: number;                           // laps with a measured fuel (or LMU energy) rate
    tireLaps: number;                           // minimum measured laps across the four wheels
    paceLaps: number;                           // laps with representative pace
    liveStintIncluded: boolean;                 // baseline includes the live in-progress stint
    exclusions: { reason: string; count: number }[]; // summed stint exclusion reasons, count desc
    missing: ("laps" | "fuel" | "tires" | "energy" | "pace" | "weather" | "compound" | "pi")[];
  };
}
```

`missing` semantics (ordered, deduplicated):

- `laps` — no completed lap at all.
- `fuel` — no stint with a usable fuel rate.
- `tires` — no stint with usable wear on all four wheels.
- `energy` — LMU only: no usable virtual-energy rate.
- `pi` — Forza: performance index unknown on every candidate.
- `compound` — compounds unknown in a game that reports compounds.
- `weather` — usable stints exist, but none match the requested weather.
- `pace` — no representative lap time. Informational: blocks only time-based race length.

`baseline !== null` ⇔ `missing` contains none of `laps|fuel|tires|energy|pi|compound|weather`.

Errors: `400 INVALID_RACE_PLAN` on invalid query; `503 STRATEGY_STORAGE_UNAVAILABLE` on storage failure.

## `POST /api/race-plans/optimize`

Unchanged request. When `sessionId` is supplied, evidence discovery uses the same live-stint rule as above.

## Saving (`POST/PUT /api/race-plans`)

A stint's `sourceStints` reference MAY point at an `active` stint. The server stores the stint
snapshot as it is at save time. Non-aggregate single `sourceStintId` references still require
sealed stints.

## Stint metrics (algorithm `stint-metrics-v7`)

Invalid laps contribute fuel, tire and energy samples, unless the recording covers only part of the
lap. They remain excluded from pace and keep the
`invalid-lap` exclusion count. The version bump rebuilds stored stints through the existing backfill.

## Integration acceptance

- IA1: Live session with one valid or invalid clean lap → `baseline` non-null, `liveStintIncluded: true`.
- IA2: No laps → `baseline: null`, `missing` starts with `laps`.
- IA3: Saving a generated plan whose source is the live stint succeeds and the plan can be activated.
