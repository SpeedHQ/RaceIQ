# Gap trend: backend plan

Contract: [gap-trend-contract.md](gap-trend-contract.md) · UI: [gap-trend-ui-plan.md](gap-trend-ui-plan.md)

## Scope

Owned files:

- `packages/shared/telemetry/live/gap-trend.ts` (new): types and constants from the contract. **Lands first; the UI plan depends only on this file.**
- `packages/shared/telemetry/live/contracts.ts`: `context.gapTrend?: LiveGapTrendData | null`.
- `packages/live-engineer-core/src/gap-trend.ts` (new): `GapTrendTracker` with `feed(frame: LiveResolvedSemanticFrame, sessionTimeMs: number): LiveGapTrendData | null`, `reset()`.
- `packages/telemetry-core/src/telemetry/live/semantics.ts`: make sure every gap, identity, pit and last-lap semantic the tracker reads is resolved in the frame it gets (extend the engineer or radar id list; no new frame type unless needed).
- `packages/backend-core/telemetry/live-pipeline.ts`: feed the tracker beside `_proximityRadar`, attach `context.gapTrend`, pass it to the trigger catalog.
- `packages/live-engineer-core/src/live-engineer-replay.ts`: same feed, so replayed callouts match live ones.
- `packages/live-engineer-core/src/race-engineer-triggers/{contracts,catalog,timing-opponent-triggers}.ts`: trigger context carries `gapTrend`; `triggerTimings` uses it; catalog registers Timings for `ac-evo`, `iracing`, `f1-2025` as well as `acc`.
- Tests: `packages/live-engineer-core/test/unit/gap-trend.test.ts` (new), `packages/live-engineer-core/test/race-engineer-triggers/timing-opponent-triggers.test.ts`.

Out of scope: radar, client, new DB data, new native semantics, changes to callout rendering copy beyond the new optional payload field.

## Tasks

1. Shared types and constants (contract "Wire shape").
2. `GapTrendTracker`: pick the source by schema precedence; keep one bounded ring buffer per side (≤ `GAP_TREND_WINDOW_MS` of samples, decimated to ≥ 250 ms spacing, no per-frame allocation); least-squares slope; resets R1–R6.
3. Pipeline + replay wiring.
4. `triggerTimings` rewrite on top of the tracker, keeping event keys, cooldown and gating. The session-type and green-flag gating must use each game's own semantics, not ACC's `session-state === 5`. If a game cannot prove race + green, its Timings trigger stays disabled for it; report that rather than guessing.

## Acceptance criteria

| ID | Criterion | Contract |
|---|---|---|
| B1 | For each source variant, a steady gap decrease of 0.01 s/s yields `direction: "closing"` and `closingSPerLap ≈ 0.01 × referenceLapS`. | C2 |
| B2 | `direction` stays `null` until the window spans 10 s. | C1 |
| B3 | Each reset R1–R6 clears only the affected side. | C4 |
| B4 | No source → `context.gapTrend` absent; the radar and all other context keys are unchanged. | C3 |
| B5 | `triggerTimings` emits the existing event keys from tracker values for ACC, AC Evo, iRacing and F1, with a 30 s cooldown and no event under caution, in pits or outside a race. | C5 |

## Edge cases

| Case | Handling | AC |
|---|---|---|
| Overtake swaps neighbour | R1 (identity games) / R3 jump (AC Evo) | B3 |
| Lapped / lapping traffic in iRacing relative | relative-gap already orders by track position; trend follows the on-track neighbour, which is what the driver sees | B1 |
| Leader (no car ahead) / last (no car behind) | that side `null` | B4 |
| No completed lap yet | `closingSPerLap: null`, `direction` still reported | B1 |
| Rewind / session restart | R4/R6 | B3 |
| Noisy 10 Hz native gaps (ACC ms quantisation) | regression over 20 s; stable deadband | B1 |

## Verification (main session, after writers stop)

- `bun test --timeout 60000 packages/live-engineer-core/test/unit/gap-trend.test.ts packages/live-engineer-core/test/race-engineer-triggers/timing-opponent-triggers.test.ts`: covers B1–B5 with synthetic resolved frames per source variant.
- E2E: shared scenarios in the [UI plan](gap-trend-ui-plan.md#e2e-scenarios), run against the real backend replaying committed recordings.
- `bun run typecheck`, `bun run lint`.
