# Race time left — backend plan

Contract: [race time left](race-time-left-contract.md). Acceptance A2, A4, A5; scenarios E1, E2.

## Scope

Owned: `packages/shared/racing/live/types.ts`, `packages/race-strategy/server/pit-tracker.ts`, `packages/race-strategy/server/race-plan-execution.ts` (+ execution snapshot type in `packages/race-strategy/contracts/`), a shared normalizer for `raceTimeLeftSeconds` under `packages/shared/racing/live/`, backend tests under `packages/race-strategy/test/` and `apps/backend/test/`.
Not owned: client/UI files, parsers (fields already exist), migrations (none needed).

## Tasks

1. Add `raceTimeLeftSeconds(packet): number | null` reading the per-game fields in the contract table.
2. Extend `LivePitData` and `PitTracker.feed` with the contract fields and rules; set `pitInLaps`/`limitedBy` to null when `pitRequired === false`. Update every `LivePitData` literal (fixtures, stories excluded — UI owns those).
3. Timed plan execution: compute live finish lap, re-anchor remaining stops/projection/forecast, expose `liveFinishLap`.
4. Tests: E1, E2 as integration tests through `LivePipeline` / plan execution, plus unit cases for the A5 edges.

## Verification

Coordinator runs E1/E2 test files, `bun run typecheck`, `bun run lint` after all writers stop.
