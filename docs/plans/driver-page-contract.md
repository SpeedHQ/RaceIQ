# Driver page: contract

Shared by the [UI plan](driver-page-ui-plan.md) and the [backend plan](driver-page-backend-plan.md). Extends the [driver profile overview contract](driver-profile-overview-contract.md), which stays valid for every field not named here.

## Data

`GET /api/drivers/profile/overview` keeps its route, `X-Game-Id` header and existing fields, including `topDetector`, `faults` and `version: 1`. Types live in `packages/shared/racing/driver-profile/overview.ts`; both sides import them from there.

Each item of `traits` gains:

```ts
minimum: { score: number; week: number };  // samples needed, in sampleUnit
samplesNeeded: number | null;               // more samples to drive before a score
weeks: DriverTraitWeek[];                   // same length, order and `from` as pace.weeks
findings: DriverTraitFinding[];             // most important first; [] when nothing was found

interface DriverTraitWeek { from: string; score: number | null; samples: number }

interface FindingBase {
  id: DriverFindingId;
  affectsScore: boolean;
  judged: boolean;       // false: more or fewer is neither good nor bad
  example: { sessionId: number; lapId: number | null };  // lapId null: open the session
}

type DriverTraitFinding =
  | (FindingBase & {
      kind: "count";
      unit: "laps" | "braking-zones" | "races";
      current: { affected: number; checked: number };         // affected is at least 1
      previous: { affected: number; checked: number } | null; // may be 0 affected
      medianTimeLossS: number | null;                          // per affected lap
      stint: { early: FindingCount; later: FindingCount } | null;  // same { affected, checked }
    })
  | (FindingBase & { kind: "spread"; currentS: number; previousS: number | null });
```

### Rules

| Trait | `sampleUnit` | `minimum.score` | `minimum.week` |
|---|---|---|---|
| Braking, trail braking, throttle, tyre management | laps | 10 | 10 |
| Consistency | sessions (3 clean laps each) | 3 | 1 |
| Racecraft | races | 5 | 5 |

- **Weeks.** A week scores with the same rules as the 90-day score, on that week's laps only. `score` is `null` under `minimum.week`; `samples` is still given. Nothing is carried over or estimated.
- **Why a score is missing.** `unavailableReason` keeps its three values. `unsupported-by-game`: the game never sends what the score needs, known without any laps. `not-analysed`: enough laps exist, some are not analysed. `not-enough-evidence`: too few laps.
- **`samplesNeeded`** is set only for `not-enough-evidence`: the minimum minus measured samples and laps that still wait for analysis, at least 1. It is `null` for the other two reasons and for a scored trait.
- **Finding ids.** `DriverFindingId` is a closed list, `DRIVER_FINDING_IDS`: 29 detector families and `score-trail-braking`, `score-consistency`, `score-clean-laps`, `score-racecraft`. Wheels are merged: a lap with two locked wheels counts once under `tire-lockup`. `faults` keeps its ids per wheel, because the AI summary cites them.
- **Which trait.** Every id belongs to one trait (backend plan). A finding with `affectsScore: false` belongs there by subject only. Findings about the car or setup, or that are only information, are not returned.
- **`judged`** is `false` for trail braking and for the findings `DESCRIPTIVE_IDS` in `packages/backend-core/driver-profile/detectors.ts` calls no proof of driver error, such as ABS activation.
- **Counts.** `checked` counts only laps where that finding could be measured. A trait without a score can have findings; one with `unsupported-by-game` has none.
- **`previous`** (and `previousS`) is `null` when either period is under `minimum.score` samples. `{ "affected": 0, … }` means it did not happen before.
- **`medianTimeLossS`** is a number only when the detector measured it. Today that is coasting, rev limiter and throttle micro-lifts. `null` never means zero.
- **`stint`** compares laps 1 to 4 of a stint with later laps, current period only. `null` when either side has fewer than 10 checked laps, when the shares differ by less than 6 in 100, or when the unit is not laps.
- **`example`** is the newest lap of the current period with the finding at its highest severity. Races and the spread point to a session.

## Example

One trait, shortened:

```json
{
  "id": "braking", "sampleUnit": "laps",
  "current": { "score": 61, "samples": 104 }, "previous": { "score": 55, "samples": 88 }, "delta": 6,
  "unavailableReason": null, "samplesNeeded": null, "minimum": { "score": 10, "week": 10 },
  "topDetector": { "id": "driving-coasting", "label": "Coasting", "lapsAffected": 48, "lapsChecked": 104 },
  "weeks": [
    { "from": "2026-06-30T09:00:00.000Z", "score": 52, "samples": 14 },
    { "from": "2026-07-07T09:00:00.000Z", "score": null, "samples": 6 }
  ],
  "findings": [
    {
      "id": "driving-coasting", "affectsScore": true, "judged": true, "kind": "count", "unit": "laps",
      "current": { "affected": 48, "checked": 104 }, "previous": { "affected": 51, "checked": 88 },
      "medianTimeLossS": 0.18,
      "stint": { "early": { "affected": 27, "checked": 40 }, "later": { "affected": 21, "checked": 64 } },
      "example": { "sessionId": 212, "lapId": 4821 }
    },
    {
      "id": "driving-downshift-over-rev", "affectsScore": false, "judged": true, "kind": "count", "unit": "laps",
      "current": { "affected": 9, "checked": 104 }, "previous": { "affected": 12, "checked": 88 },
      "medianTimeLossS": null, "stint": null, "example": { "sessionId": 209, "lapId": 4770 }
    }
  ]
}
```

Too few laps: `"score": null`, `"unavailableReason": "not-enough-evidence"`, `"samplesNeeded": 4`. Racecraft outside F1 25: `"unavailableReason": "unsupported-by-game"`, `"samplesNeeded": null`, `"findings": []`, 26 weeks with `"score": null, "samples": 0`.

## Errors

| Status | Body | When |
|---|---|---|
| 400 | `{ "error": "Missing or unknown X-Game-Id header" }` | As today |
| 500 | The server's normal error | Reading the database failed |

No laps is not an error: 200 with all six traits. Analysing laps, the AI summary, its runs and Details keep their routes unchanged.

## Not in this contract

A filter by car, track or period; a start date for a focus; figures per corner.

## Integration acceptance

- I1: the page shows the scores, weekly points and finding counts the endpoint returns for a seeded game.
- I2: **See an example lap** opens a lap that has the finding.
- I3: after **Analyse remaining laps**, scores, weeks and findings change without a reload.
- I4: a game without grid positions shows racecraft as not supported, and never asks for more races.

These run on the real server with a seeded database after both sides are done. The main session owns that check.
