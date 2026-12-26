# 100-lap replay: backend plan

[Contract](sliced-replay-contract.md) · [UI plan](sliced-replay-ui-plan.md) · ADR: [0028](../adr/0028-track-sliced-recordings.md)

Status: approved, in progress. Same PR as [track-sliced recordings](track-sliced-recordings-plan.md).

## Scope

In: `POST /api/laps/replay-window`, its worker job and its tests. Out: UI, opponents, imported laps beyond whole-lap fallback, changes to existing replay routes.

Owned files: the route in `packages/lap-replay/server/`, its contract types in `packages/lap-replay-contracts/`, and one worker job.

## Approach

1. Validate the request and resolve all laps in one query. Reject mixed games or tracks.
2. Fan out through the parallel loader. Each worker calls `readLapRange`, thins packets and writes typed arrays.
3. Encode in request order. Nothing is cached beyond the existing slice memory.

## Acceptance criteria

- **RB1:** responses follow the contract, and every sample equals a packet from `getLapById`, for all games.
- **RB2:** for sliced laps no whole lap is decoded.
- **RB3:** one 5% window for 100 laps, not in memory, takes less time than the window lasts at normal speed, for every game. Target: under 1 s for F1 and LMU with 4 workers.
- **RB4:** aborting stops queued work, and recording keeps priority.
- **RB5:** one bad lap never fails the request.

## Edge cases

| ID | Case | Handling | Criteria |
|---|---|---|---|
| B1 | Lap without slices, imported or GT7 | Whole-lap fallback, same response | RB1 |
| B2 | Lap shorter than the window start | `ready`, `count: 0` | RB1 |
| B3 | Car stationary or reversing in position mode | Every pass, in time order | RB1 |
| B4 | No world position, as in iRacing | `no-position` | RB1, RB5 |
| B5 | Lap deleted or damaged during the request | `not-found` or `unreadable` | RB5 |
| B6 | Mixed games or tracks, duplicate ids, 101 ids, window too long, end before start | 400 | RB1 |
| B7 | Live session starts during the request | Existing pool rules decide; the request finishes or reports the pool's error | RB4 |

## Validation

Route tests call the real app with real sliced bundles from the per-game parity harness and compare samples with whole laps (RB1, RB2, B1 to B6). Pool tests cover RB4 and B7. The benchmark covers RB3. Shared scenarios X1 to X5 are in the contract and depend on both plans.
