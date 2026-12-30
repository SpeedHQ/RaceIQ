# Driver page: backend plan

Contract: [driver-page-contract.md](driver-page-contract.md). UI: [driver-page-ui-plan.md](driver-page-ui-plan.md).

## Scope

The overview endpoint returns the new trait fields. No new route, no database migration, no new analysis, no change to the scores or to the AI summary. Everything comes from data the endpoint already loads, plus two columns the queries leave out: the lap number, and the session id of a race.

## What the code does today

- `apps/backend/src/driver-profile/load-overview.ts`: reads 180 days of laps, their stored findings and races, then builds the answer. It opens no recording and calls no model.
- `packages/backend-core/db/driver-profile-queries.ts:9` reads the laps without the lap number; `getDriverRaceResults` in the same file reads races without the session id.
- `packages/backend-core/lap-analysis/metrics-store.ts:259` reads stored findings 500 laps at a time. A lap without a current analysis is missing from the result.
- `packages/backend-core/driver-profile/overview.ts` scores each trait for two windows (`measureTrait`) and keeps only the top finding. `buildPace` already makes the 26 weeks.
- Racecraft is the only trait that can report `unsupported-by-game`. A trait whose findings the game cannot supply reads "not enough evidence" today, which wrongly asks for more laps.
- The server does not cache the answer; the client caches it. That stays.

## Findings per trait

| Trait | Lowers the score (families in `TRAIT_DETECTORS`) | Shown, does not change the score |
|---|---|---|
| Braking | the 5 existing | `driving-downshift-over-rev`, `driving-over-slowing`, `driving-abs-activation` |
| Trail braking | `score-trail-braking`: braking zones without brake while turning | `driving-early-braking` |
| Throttle | the 5 existing | `driving-delayed-throttle-pickup`, `driving-rev-limiter`, `driving-traction-control-activation`, `driving-unused-drs`, `mech-ers-depletion` |
| Consistency | `score-consistency`: median spread of the sessions, in seconds | `score-clean-laps`, `driving-kerb-riding`, `driving-steering-sawing`, `driving-wheels-off-track`, `driving-wheels-off-track-partial` |
| Tyre management | the 5 existing | `driving-counter-steer` |
| Racecraft | `score-racecraft`: races finished behind the grid position | none |

Not returned: `mech-fuel`, `mech-peak-power`, `mech-boost-anomaly`, `driving-low-pedal-window`, `driving-trail-brake` as a finding, `susp-*`, `tire-temp-split`, `tire-pressure-imbalance`, `tire-rapid-pressure-loss`, `tire-surface-*`.

Order: findings that lower the score first, by summed severity, then laps affected, then id; then the other judged findings in the same order; the ones that are not judged come last.

## Tasks

- **T1** `packages/shared/racing/driver-profile/overview.ts`: the contract types and `DRIVER_FINDING_IDS`.
- **T2** `packages/backend-core/db/driver-profile-queries.ts`: select `lapNumber` for laps and `sessionId` for races.
- **T3** `packages/analysis-core/src/racing/analysis/laps/insights/scan-coverage.ts`: a function that lists the detectors a game can never supply, from the same `UNAVAILABLE_RULES`, treating everything a lap might lack as present.
- **T4** `packages/backend-core/driver-profile/overview.ts`: `minimum`, `samplesNeeded`, `weeks` and the wider `unsupported-by-game`. Sort laps and races into weeks once and reuse `measureTrait` per week.
- **T5** New `packages/backend-core/driver-profile/findings.ts`, because `overview.ts` is already 346 lines: the trait table above, counts, previous period, time loss, stint split and example.
- **T6** `packages/backend-core/driver-profile/README.md`: point to this contract.
- **T7** The tests below.

T1 comes first; the UI needs it too. T2 and T3 are independent. T4 and T5 follow.

**Stints.** The lap query already returns out, in and pit laps. A stint starts at the first lap of a session and after every `out_lap`, `in_lap`, `pit_lap`, `grid_start` or `reset`. The position in the stint comes from the lap number, so a missing lap still counts.

## Cost

- Queries stay the same in number: totals, laps, bests, races, and one read per 500 laps. None per lap, week or finding.
- Work grows with laps times stored findings: one pass for the two periods, one for the weeks, one for the findings.
- The answer grows by at most 156 week rows and 33 findings, however many laps there are.
- Measured with 5,000 synthetic laps, building the answer takes no more than twice as long as today on the same machine. If it does, scan each lap once into a small per-trait record and add those up.

## Acceptance and tests

Pure rules in `packages/backend-core/test/unit/driver-profile/overview.test.ts`; the endpoint in `apps/backend/test/integration/driver-profile/overview-route.test.ts`, on a real temporary database.

| Id | Behaviour | Test |
|---|---|---|
| B1 | A week scores by the 90-day rules; `null` with its `samples` under the minimum | 10 and 9 laps in neighbouring weeks; one session; 5 and 4 races |
| B2 | `weeks` matches `pace.weeks` in length, order and `from` | Compare both lists |
| B3 | Every finding with its own `checked`, wheels merged, in order | A lap with two locked wheels; a detector missing in some laps; more than five findings |
| B4 | Previous period, or `null` under the minimum | 9 and 10 earlier laps; earlier laps without the finding |
| B5 | Time loss only where measured | Coasting with, lockup without |
| B6 | Stint split, and `null` when small or alike | Pit stop inside a session; 9 early laps; a difference of 5 and of 6 in 100 |
| B7 | Example is the newest worst lap of the current period; a session for races and spread | An older, worse lap from the previous period is not picked |
| B8 | The three reasons and `samplesNeeded` | Too few; enough but not analysed; not supplied by the game, with 0 and with many laps |
| B9 | Apart from the wider `unsupported-by-game`, scores, `faults`, `topDetector`, strength, next, pace and the AI prompt are unchanged | Existing tests pass without edits to their expected values |
| B10 | Same number of queries for 50 and 5,000 laps, apart from one read per 500 | Count statements |
| B11 | Every finding belongs to exactly one trait; the ones that are no proof of error have `judged: false` and come last | Table check; ABS activation on every lap stays behind one lockup |

## Edge cases

| Case | Handling | Id |
|---|---|---|
| No laps | 200, six traits, empty findings, 26 empty weeks | B1, B8 |
| Laps wait for analysis and are too few even then | "Not enough", `samplesNeeded` counts the waiting laps as driven | B8 |
| Analysis fails for some laps for good | They stay unanalysed; the other laps still count | B8 |
| Analysis version changed after an update | Laps read as not analysed until the existing re-analysis runs; no old findings are mixed in | B8 |
| A stored finding the app no longer knows | Left out | B3 |
| Lap exactly on a week or period border | Belongs to the later one, as today | B1 |
| Session across a week border | Each week uses its own laps | B1 |
| Laps deleted while the page is open | The next load has a new example; an old link shows the app's normal missing lap page | B7 |
| Laps of other drivers | Left out by the existing query | B9 |
| Old laps without a classification | Count as pace laps, as today; the stint starts at the session | B6 |

## Verification

The tests above, typecheck of the changed packages, and one timing with 5,000 synthetic laps before and after. Then I1 to I4 of the contract.
