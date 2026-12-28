# Live quick race plan — backend plan

Contract: [live-quick-race-plan-contract.md](live-quick-race-plan-contract.md) · UI: [live-quick-race-plan-ui-plan.md](live-quick-race-plan-ui-plan.md)

## Scope

Owned: `packages/race-strategy/server/{lap-metrics,race-plan-queries,race-plan-routes}.ts`,
`packages/race-strategy/contracts/{race-plan,race-plan-evidence}.ts`, race-strategy integration tests.
Excluded: recalculation rules, durable strategy runtime, pace evidence.

## Tasks and acceptance

| ID | Change | Acceptance |
|---|---|---|
| B1 | `aggregateLapMetrics`: `invalid-lap` no longer clears fuel, tire or energy samples; pace still excluded. Bump `STRATEGY_ALGORITHM_VERSION` to `stint-metrics-v6`. | Invalid lap yields `fuelUsed`, `tireWear`, `virtualEnergyUsed`; `lapTimeSeconds` null; `exclusionReason` `invalid-lap`. |
| B2 | Generation evidence and save accept the live session's `active` stint (`sessionId` query / optimize `sessionId`). | IA1, IA3. Unsealed non-live sessions remain excluded. |
| B3 | `getRacePlanGenerationReport` returns `{ baseline, readiness }` per contract; route returns it. | IA2; `missing` reports `weather` when only other-weather evidence exists. |

## Edge cases

- Live stint with zero measured laps → not eligible; readiness counts its completed laps.
- Live stint closes between generate and save → stored as completed; still valid.
- Recording sessions remain excluded.
- Active stint of a session that is not the requested live session → excluded.

## Verification

- Integration: `packages/race-strategy/test/integration/race-plan.test.ts` (B2, B3), `stint-strategy.test.ts` (B1).
- E2E: shared scenario in the UI plan through the compiled server.
