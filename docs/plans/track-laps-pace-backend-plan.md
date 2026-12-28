# Track laps pace: backend plan

Contract: [track laps pace and tyre filter](track-laps-pace-contract.md). UI counterpart: [UI plan](track-laps-pace-ui-plan.md).

## Scope

Store the tyre compound of each lap and return it from `GET /api/tracks/:trackId/all-laps`. No new endpoint, no change to lap timing, validity or classification.

## Owned files

- `packages/db/schema.ts`, `packages/db/migrations.ts`: nullable `laps.tyre_compound`, appended migration v85.
- `packages/game-sdk/src/lap-analysis/lap-fuel-tyre.ts`: `deriveTyreCompound`, written with the other per-lap metrics at lap save.
- `packages/game-sdk/src/telemetry/pipeline-ports.ts`, `packages/backend-core/telemetry/pipeline-ports.ts`, `packages/backend-core/db/lap-mutation-queries.ts`, `apps/backend/scripts/data/seed-replay.ts`: carry the compound through `setLapMetrics`.
- `packages/backend-core/db/lap-read-queries.ts`: `LapSummary.tyreCompound`, lap ids still to derive.
- `packages/backend-core/db/lap-reprocessing-queries.ts`: reprocessed laps are derived again.
- `packages/backend-core/lap-analysis/tyre-compound-backfill.ts`: background derivation for stored laps.
- `packages/tracks-catalogue/server/leaderboard-routes.ts`: response field.
- `apps/backend/src/runtime/startup-jobs.ts`: starts the backfill at server start.

## Storage

`laps.tyre_compound`: `NULL` means not derived yet, an empty string means derived and the source reported none, any other value is the source's compound string. The API returns `null` for both `NULL` and empty.

## Tasks

1. Migration and schema column.
2. `deriveTyreCompound(packets)`: first frame carrying `f1.tyreCompound` (not `unknown`), `acc.tireCompound`, or LMU front/rear compound.
3. `persistLapMetrics` writes fuel, wear and compound for every saved lap.
4. `setLapMetrics` keeps the stored compound when the caller does not pass one, so the experiment lap-metrics fill cannot clear it.
5. Backfill: mark `NULL` laps of games without a compound channel as derived in one update; load the remaining `NULL` laps in batches of 20, derive, store. One run at a time.
6. Route returns `tyreCompound`; the backfill starts with the maintenance jobs at server start.

## Acceptance criteria

- B1 (IC1): a lap saved through the capture pipeline stores the compound of its first compound-bearing frame.
- B2 (IC3): a lap saved from frames with no compound stores the empty marker and the API returns `null`.
- B3 (IC2): `all-laps` returns `null` for an underived lap, and the derived compound after the backfill settles.
- B4: a second backfill run does not load telemetry for laps already derived.
- B5: the experiment lap-metrics fill leaves a stored compound unchanged.
- B6: reprocessing a lap clears its compound so it is derived from the new telemetry.

## Edge cases

| Case | Handling | Criteria |
| --- | --- | --- |
| Compound changes during the lap (pit lap) | First compound-bearing frame wins | B1 |
| F1 25 reports `unknown` on early frames | Skipped; the next frame with a real compound is used | B1 |
| LMU front and rear differ | Stored as `front / rear` | B1 |
| Stored lap has no telemetry available | Left `NULL`; retried on a later request, which loads nothing | B3 |
| Second backfill call while one runs | Joins the running backfill | B4 |
| Backfill fails part-way | Error is logged; derived laps stay stored; next start resumes | B3 |

## Verification

- `apps/backend/test/unit/lap-analysis/persist-lap-metrics.test.ts`: B1, B2 and the edge cases for `deriveTyreCompound`.
- `apps/backend/test/integration/tracks/track-lap-tyre-compound.test.ts`: real database and route for B3, B4, B5.
- Browser E2E is owned by the [UI plan](track-laps-pace-ui-plan.md#verification): scenario E5 reads the real `all-laps` response of the seeded server.
- `bun run typecheck`, `bun run lint`.
