# Setups list: backend plan

Contract: [setups-list-contract.md](setups-list-contract.md). UI: [setups-list-ui-plan.md](setups-list-ui-plan.md).

## Scope

`packages/db/tune-queries.ts` (`getTunes`), its types, the `/api/tunes` route only if it maps rows, and tests in the owning package. No schema change, no migration, no new endpoint.

## Approach

One grouped read for all returned tunes, not one query per tune, on `readDb`. Counts and best laps may be two statements. Keep `bestLapTime` as it is.

## Acceptance and tests

| Id | Behaviour | Unit test on a real temporary database |
|---|---|---|
| B1 | Counts include invalid laps; best lap does not | mixed laps on one track |
| B2 | Tracks are ordered by laps, then id; the sum matches | laps on three tracks |
| B3 | Sector times belong to the best lap | slower lap with other sectors |
| B4 | Laps of another car, game or (track-specific tune) track are left out | one lap of each |
| B5 | No laps gives zero and an empty list; no eligible lap gives `null` | both |
| B6 | `carId` and `gameId` filters still apply | filtered request |
