# Automatic race plan — backend plan

Contract: [auto-race-plan-contract.md](auto-race-plan-contract.md) · UI: [auto-race-plan-ui-plan.md](auto-race-plan-ui-plan.md)
ADR: [Automatic race plans](../adr/0023-automatic-race-plans.md)


## Scope

Owned files:

- `packages/race-strategy/contracts/{race-plan,race-time-strategy,race-rules}.ts`, plus a new
  `contracts/auto-race-plan.ts` for the status type, the lock constant and shared generation defaults.
- `packages/race-strategy/server/{race-plan-execution,race-plan-queries,race-plan-routes,durable-strategy}.ts`,
  plus a new `server/auto-race-plan.ts`.
- `packages/shared/racing/live/race-time-left.ts`, for the race-session classification helper.
- Race-strategy integration tests and the Playwright `race-strategy` project.

Excluded:

- Optimizer algorithm changes.
- Opt-in for games other than AC Evo.
- New voice or engineer callouts.
- Changes to the quick race plan dialog's behaviour, beyond reading the shared defaults.

## Tasks and acceptance

| ID | Change | Acceptance |
|---|---|---|
| B1 | Add `RacePlan.origin` to the schemas. `RacePlanSaveSchema` rejects `auto`. List, summary and active queries filter `json_extract(payload,'$.origin') IS NOT 'auto'`. | IA7. Saving `origin: "auto"` returns 400. |
| B2 | Add `raceSessionKind(packet): "race" \| "other" \| "unknown"` next to `raceTotalLaps`. AC Evo maps `acEvo.sessionType`; every other game returns `"unknown"`. | AC Evo `race` returns race; `hot_stint`/`practice` return other; ACC returns unknown. |
| B3 | Add `server/auto-race-plan.ts`. `evaluateAutoRacePlan(sessionInfo, lastPacket, lap)` applies the contract's generation rules 1–8 and returns `{ status, plan \| null }`. Reuse `getRacePlanGenerationReport`, `optimizeRacePlanResult` and `defaultMinPitStops`; add no parallel rate maths. | Unit-level integration test for each `state` and `reason`. |
| B4 | Wire B3 into the lap path in `processLiveLapInternal`, inside the existing per-session lap queue, after the plan-capture step. If there is no session plan, insert the automatic plan into `race_plans` and `session_race_plans`, without `active_race_plans`. If the plan is provisional, update it in place and re-anchor the execution. Record a `auto-plan-ready` info strategy event once. Notify the snapshot. | IA1, IA5. Two quick laps queue serially and produce one plan id. |
| B5 | Lock detection: measured laps ≥ `AUTO_PLAN_LOCK_LAPS` (fuel laps when tyre wear is unavailable), a pit-lane visit, or a lap inside the first stop window. Persist the lock flag in the strategy state JSON so it survives a restart. | Lock reached on lap 3 or at the first pit visit, whichever comes first. After a restart, the state is still locked. |
| B6 | `saveReplacementInTransaction`: when the original plan has `origin: "auto"`, the replacement keeps `auto` and skips the `active_race_plans` upsert. | Adopting a recalculated automatic plan leaves `active_race_plans` empty. |
| B7 | Add `POST /api/race-plans/:id/keep` per the contract. When `activate` is true, it calls `setActiveRacePlan` in the same transaction. | IA4. 404 and 409 cases covered. |
| B8 | Add `autoPlan` to `RaceStrategySnapshot` and its schema, computed in `getRaceStrategySnapshot`. Derive `replaced` when the execution's `originalPlanId` was automatic and the current plan is a driver plan. Derive `kept` when the session plan's id equals an automatic plan id that is now `origin: "driver"`. | IA3. Snapshot schema round-trips every state. |
| B9 | Read the `autoRacePlanEnabled` setting (contract) in B3. | IA6. Toggling the setting mid-race stops future generation; an existing provisional plan stays as it is. |
| B10 | Prune old plans on each new automatic generation: delete `origin: "auto"` rows that no `session_race_plans` row references. | Deleting a session and then starting a new race removes the orphaned automatic plan. |
| B11 | Plan-less pit estimate reserve: `getActivePlanFuelReserve` falls back to the session's automatic plan reserve when the scope has no active plan. | The pit estimate uses the automatic plan's reserve while it is active. |

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| History exists before lap 1 completes | The plan is generated at the first completed lap from the historical baseline. | IA1 |
| Out-lap or first lap only, no history | No usable rates yet, so the state is `waiting` / `evidence` with `missing` from readiness. | IA1 |
| Session type is provisional at start (AC Evo name fixups, `correctProvisionalAcEvoSessionType`) | Classify per lap from the live packet. A plan is never created while the session type is `unknown`. | IA6 |
| `FuelCapacity` missing or 0 | The state is `waiting` / `capacity`. Retry on each lap. | — |
| Total laps and time left both unknown | The state is `waiting` / `race-length`. | — |
| Timed race with no pace | The state is `waiting` / `evidence` with `pace` in `missing`. | IA5 |
| Optimizer failure | The state is `failed` with the error code, and RaceIQ retries the next lap. Errors are not thrown into the lap queue. | — |
| Driver activates a plan while the automatic plan is provisional | The existing `switchSessionPlanOnActiveChange` replaces it, and B3 stops because the session now has a driver plan. | IA3 |
| Driver deletes the active plan mid-race | The session keeps its captured plan (existing behaviour). No automatic plan is created, because a session plan exists. | IA2 |
| Server restart mid-race | Status is recomputed from the stored plan, its origin and the persisted lock flag. | B5 |
| Session ends, or AC Evo starts a new session | A new session id starts with fresh eligibility. The old automatic plan stays linked to the old session for review. | — |
| Wet race with no wet evidence | Readiness reports `weather`, so the state is `waiting` / `evidence`. | — |

## Verification

- Integration tests, `packages/race-strategy/test/integration/auto-race-plan.test.ts` (new): B1, B3–B11.
  They use the real SQLite database and the lap path, built from the existing patterns in
  `race-plan-execution-live.test.ts`.
- E2E: the shared scenarios in the [UI plan](auto-race-plan-ui-plan.md#e2e), run through the compiled
  server with a synthetic AC Evo race capture replayed through the real pipeline.
- `bun run typecheck` and the release-notes test.
