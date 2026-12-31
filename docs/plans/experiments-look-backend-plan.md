# Experiments pages: backend plan

Contract: [experiments-look-contract.md](experiments-look-contract.md). UI: [experiments-look-ui-plan.md](experiments-look-ui-plan.md).

## Scope

Number the trips out of the pits inside a test and serve version averages. No change to verdicts, setup confirmation, lap linking or statistics.

## Tasks

- **B1 Storage.** Append migration 105: `laps.experiment_outing INTEGER`, `experiment_runs.outing INTEGER NOT NULL DEFAULT 1`. Update `packages/db/schema.ts` and the experiment lap selection. No backfill.
- **B2 Pit exit.** `packages/backend-core/experiments/run-service.ts` watches the live pit signal of the open test and raises the outing on the next exit after a linked lap. Reuse the pit signals in `packages/race-strategy` (`pit-cycle.ts`). Do not derive it from saved `out_lap` rows: a return to the garage can discard that lap.
- **B3 Link.** `linkLapToRun` stores the outing the lap was driven in, not the outing at save time. A lap that finishes in the pits belongs to the outing that is ending.
- **B4 View.** Add `outing`, `inPits` and `outings` to `ExperimentRunView` and to every publisher, including the live worker.
- **B5 Summary.** Add the route in `packages/setups/server/experiments/`, next to `lap-routes.ts`. Reuse the lap analysis that feeds the review page, and cache per lap id so a repeated request decodes no telemetry again.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Driver enters and leaves the pits without a lap | Outing stays the same | B-A2 |
| Disconnect while on track, same session resumes | Same outing | B-A3 |
| Disconnect, then a new session with the same car and track | Next outing after a linked lap | B-A3 |
| RaceIQ restarts | Outing read from the row; pit state unknown until the first packet | B-A4 |
| Pit signal flickers | Exit counts only after a stable in-pits state | B-A2 |
| Version changes while driving | Next outing, old laps unchanged | B-A5 |
| Lap assigned by hand | Keeps the outing it was driven in | B-A5 |
| Game without tire or brake data | `null` values | B-A6 |

## Acceptance

- **B-A1** Laps carry outing 1, 2, 3 after two pit stops, also past the target.
- **B-A2** Empty trips and signal flicker create no outing.
- **B-A3** Disconnect and session change follow the table.
- **B-A4** Restart keeps the number.
- **B-A5** Version change and manual assignment follow the table.
- **B-A6** The summary follows the contract, including empty and unknown versions.

## Verification

Extend `apps/backend/test/integration/experiments/runs/run-pipeline.test.ts` (B-A1 to B-A3) and `run-service.test.ts` (B-A4, B-A5), which run the real pipeline and database. Test the summary over HTTP beside the existing experiment route tests (B-A6). Then run the shared scenario in the contract.
