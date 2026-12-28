# Race Strategist backend plan

ADR: [Race strategist edits only the unsaved planner draft](../adr/0020-race-strategist-edits-unsaved-drafts.md)

Contract: [race-strategist-contract.md](race-strategist-contract.md). Parallel: [UI plan](race-strategist-ui-plan.md).

## Scope

Owns: agent, tools, draft-op engine, chat routes (plan + draft threads, adopt), pure simulation core, shared plan validation module, integration tests, eval scorer.
Excludes: planner UI, translations, live in-race AI, any persistence of plan rows by the agent.

## Files

|Path|Change|
|---|---|
|`packages/race-strategy/server/race-plan-simulation.ts`|Pure `simulateRacePlan(draft, generation, totalLaps, loadEvidence)` mirroring the UI generator (`generateRacePlanStints` + planner tire thresholds) and `planningRates`; the recalculation route is unchanged|
|`packages/race-strategy/contracts/plan-validation.ts`|Shared owner (backend): move `validStints`/`validDraft`/issue derivation out of `RaceStrategyPlanner.tsx`; add `RacePlanDraftSchema`|
|`packages/race-strategy/contracts/draft-ops.ts`|Pure `applyDraftOps(draft, ops, ctx) → result` per contract; shared so UI can reuse path semantics|
|`packages/race-strategy/server/index.ts`|Export `simulateRacePlan`, `planningRates`, evidence loader|
|`packages/assistant/src/mastra/agents/race-strategist.ts`|Agent + instructions: simulate before quoting, edit only via `update_plan_draft`, one coherent edit per request, report `reason` verbatim, never claim the plan is saved|
|`apps/backend/src/mastra/agents/race-strategist.ts`, `apps/backend/src/mastra/tools/race-strategist.ts`|Tool binding; per-turn state (simulations map, working draft, base revision) in request context|
|`apps/backend/src/ai/agents.ts`, `apps/backend/src/mastra/index.ts`|Register agent|
|`apps/backend/src/routes/race-plan-chat-routes.ts`|`createRacePlanChatRoutes(overrides)` following `laps/chat-routes.ts`; plan and draft thread routes; adopt; mount in `routes/index.ts`|
|`packages/race-strategy/server/race-plan-queries.ts`|`deleteRacePlan` deletes thread `race-plan-<id>`|
|`packages/assistant/src/mastra/evals/scorers/strategy-grounding.ts`|Numbers in answer ⊆ context + tool outputs; threshold 1.0, local-only|

## Tasks

1. BT1 `simulateRacePlan` mirrors the planner generator; existing recalculation tests unchanged and green (no recalculation refactor).
2. BT2 `plan-validation.ts` + `RacePlanDraftSchema` (first: UI depends on it; publish signature before UI UT3).
3. BT3 `draft-ops.ts`: every op, all-or-nothing, `changes` paths, chaining.
4. BT4 Tools: `simulate_plan` (returns `sim-N` ids, stints, rates), `list_stint_history`, `update_plan_draft` (returns `editId`, `baseRevision`, `before`, `draft`, `changes`, `baselines`; increments the turn revision after each successful edit).
5. BT5 Agent + per-turn context block (draft, revision, evidence baseline, `supportsRaceRefueling`, fuel unit, current issues).
6. BT6 Routes: history/stream/clear for plan and draft threads; adopt with `CHAT_THREAD_EXISTS` (`{adopted:false}` when no draft thread exists); reuse `reserveChatRun`, `resolveActiveThread`, `chatMemoryOptions`.
7. BT7 Integration test `apps/backend/test/integration/ai/chat/race-strategist.test.ts`: fetch-spy fake OpenAI-compatible SSE model driving the real route and tools.
8. BT8 Delete threads (`race-plan-<id>`) on plan delete. BT9 scorer + two fixtures.

## Acceptance

|ID|Criterion|Contract|
|---|---|---|
|B1|`simulateRacePlan` equals `generateRacePlanStints` for same inputs; recalc responses unchanged|S3, I1|
|B2|Each `DraftOp` matches contract semantics; invalid op rejects whole call with `opIndex` (`null` when the final draft fails validation)|S4, S5|
|B3|Chained calls in one turn build on prior output; `baseRevision` echoes posted revision|S4, S6|
|B4|Identity fields and `fuelUnit` never change via ops|Principle|
|B5|No tool writes `race_plans` rows|Principle|
|B6|Route errors per contract incl. header/identity mismatch, adopt conflict|Errors|
|B7|Adopt moves history; plan delete removes thread; clear starts new generation|S7|

## Verification

- Unit (pure, cheap edge coverage): `draft-ops.ts` op matrix and contract edge rows (tankFraction, no-refuel, time mode, invalid layout).
- Integration: real routes + SQLite + fake model for B1–B7 and I1, I3, I5.
- E2E: UI plan E1–E7 (UI owns `packages/race-strategy/test/e2e/race-strategist.spec.ts`, using the same fetch-spy fake model approach).
- `bun run typecheck`; `bun run test:ai` locally when key present (not gating).

## Risks

- Model over-edits → ops are explicit, all-or-nothing, undoable, unsaved; scorer catches invented numbers.
- Simulation drifting from the UI generator → B1 compares against `generateRacePlanStints` directly.
- Validation move from planner → BT2 keeps planner behavior identical; UI plan verifies.
