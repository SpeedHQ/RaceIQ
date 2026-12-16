# Race-time strategy backend implementation

Contract: [race-time strategy contract](race-time-strategy-contract.md). ADR: [Race plans optimise projected race time](../adr/0022-race-plans-optimise-projected-race-time.md). The contract owns types, rules, endpoints, acceptance criteria (C1–C25), scenario cases (S1–S15, L1–L22), quality cases (Q1–Q20) and E2E scenarios (E1–E28); this plan maps backend work to them.

## Scope

Backend owns: the shared contract types and the pure optimiser (prerequisite for the UI), lap-conditions capture and backfill, the pace and pit-time models, forecast parsing, the live execution tracker, persistence, routes, messages and settings fallbacks. Excluded: client components, translations, and the non-goals listed in the contract. Planner recalculation (`server/race-plan-recalculation.ts`) and the adherence model (`contracts/strategy-adherence.ts`) are not changed.

Prerequisite: ADR 0022 is accepted before P0 starts.

## Phases

Order: P0 → P1 → P2 → P3 → P5; P4 (docs) closes each milestone. P2 needs P1's rows; P3 needs P2's evidence; P5 needs P3's execution state. Phases map to the contract's delivery milestones: **M1** = P0, P1, P2; **M2** = P3 and P5's pit-lane entries and published state; **M3** = P5's damage, strategy events, trigger source and new plan line. A milestone's verification (its criteria, scenario cases and E2E scenarios) passes before the next starts. Each milestone begins with its rows of the contract's "Checks before implementation" (V1 and V5 for M1, V6 for M2, V2–V4 for M3). M3's tables move from v98 to a new v99 migration.

### P0 — Shared prerequisite (blocks nothing in the UI beyond types)

1. `packages/race-strategy/contracts/`: add `WetnessBucket`, `LapConditions`, `PaceCell`, `PitTimeModel`, `PaceEvidence`, `PlanProjection`, `RankedPlan`, `TyreVerdict`, `PitStopRecord`, `RacePlanExecution`, and the optional `minPitStops`/`maxPitStops`/`expectedConditions`/`projection` fields on the race-plan schemas, with schema validation rejecting min above max (400). Old saved plans must still parse. Fuel units reuse the existing `"L" | "tankFraction"`.
2. `contracts/optimize-race-plan.ts`: `optimizeRacePlan` per the contract's Optimiser section. Feasibility first, then projected race time with the margin gate, then compound tie-break; F1 two-compound rule, `minPitStops`/`maxPitStops` as hard bounds on the stop-count range (stops already made counted when started from live state; 422 naming the limit when it cannot be met; `stopLimitExceeded` live, C18, S13–S15, L14), compound class vs expected conditions; forecast-to-stint mapping and `conditionsSource`; exclusion of unmeasured compounds and cold-start fallback to `generateRacePlanStints`. Supports a `fromLap`/state start for live use.
3. `contracts/race-rules.ts`: compound class (dry, inter, wet) per game; the F1 two-compound rule; wetness bucket → weather category projection.

### P1 — Data capture (C1, C13)

4. `packages/db/schema.ts` + migration v97 (`packages/db/migrations.ts`):
   - `lap_conditions`: lap_id PK → laps (cascade delete), session_id, game_id, car_id, track_id, pi, lap_seconds, valid, classification, compounds JSON, wetness, fuel_start, fuel_end, fuel_unit, wear_start JSON, wear_end JSON, recorded_at, status `ok|unavailable`, derivation_version. Index `(game_id, car_id, track_id, wetness)`.
   - `pit_stop_measurements`: PK `(session_id, lap)`, game_id, car_id, track_id, pi, reference_lap_seconds, reference_source, in_lap_seconds, out_lap_seconds, in_lap_loss_seconds, out_lap_loss_seconds, stationary_seconds, stationary_in, total_loss_seconds, fuel_added, tyres_changed JSON, energy_added, recorded_at. Index `(game_id, car_id, track_id)`. Written when the out-lap completes, live and in backfill, by the same function.
5. Lap completion: write `LapConditions` from race-strategy's existing saved-lap handling in `server/durable-strategy.ts` (where `persistStrategyLapMetrics` runs with the saved `lapId`), through a new `server/lap-conditions-queries.ts`. `packages/backend-core` is not touched: `race-strategy` already depends on it, so the write cannot live in `lap-mutation-queries.ts`. The wetness bucket comes from a new bucket function beside `weatherCategory` (`server/strategy-context.ts`) covering F1, ACC rain intensity and grip, iRacing TrackWetness and LMU; `weatherCategory` becomes its projection.
6. Backfill: `server/lap-conditions-backfill.ts`, modelled on `strategy-backfill.ts`. Newest sessions first, reads stored frames once, idempotent, resumable, `shouldStop`-aware, yields between sessions. Started from the runtime after boot, never on the ingest path. Also backfills `pit_stop_measurements` from past sessions' stops. Laps without frames are stored as `unavailable` and leave `pending`.

### P2 — Models and forecast (C2, C3, C12)

7. `server/pace-evidence.ts`: weighted least-squares fit per compound × bucket with recency half-life, the valid/invalid weighting, the slope identifiability rules, live blending, and standard error of the predicted mean lap. Pit-time fit from `pit_stop_measurements` per the contract's Pit loss rule: lane loss, per-term service fit with the variation requirements, `sum` vs `max` composition, per-term fallback to the five new settings keys in `@raceiq/runtime-config/settings`, and the 25% standard error on settings values. Returns `PaceEvidence` including backfill progress. Cached per game, car, track and PI; invalidated by a `LapConditions` or `pit_stop_measurements` write for that key. The optimiser charges per-stop pit loss from each stop's planned service, deducts it from the clock in timed races, and reports `pitSeconds`.
8. Forecast, normalised to `{ minutesFromNow, wetness }`:
   - F1: parse the session packet's weather forecast samples in `packages/game-f1-2025` (new; none parsed today).
   - ACC: add the 10- and 30-minute rain forecast fields to `packages/capture-formats/src/acc/structs.ts` and `packages/game-acc` (new capture fields; older recordings yield no forecast).
   - LMU: reuse the REST forecast nodes in `packages/game-lmu/src/supplemental-rest.ts`.
   - Native channels stay one-to-one per the [telemetry semantic rules](../reference/semantics.md); bucketing is an explicit consumer projection.

### P3 — Live execution (C7–C11)

9. Pit-stop detection: extend `StrategyBoundaryTracker` output with per-stop service flags (fuel added, per-wheel wear drop, compound change, energy added) instead of the single reason string. A pit-lane entry without service records nothing.
10. `server/race-plan-execution.ts`, driven from `durable-strategy.ts` after the lap is saved: in-order stop matching, per-wheel `change` and `compound` verdicts, on-plan re-anchoring within 1 lap, off-plan detection with its `OffPlanReason`, margin gate and hysteresis for on-plan recalculation, box suggestion. Optimiser runs are queued off the ingest path and coalesced to the latest lap.
    - Replacement plan: on an off-plan event, run the optimiser from current state, save the result as a new race plan (`derivedFrom`, driven stints as actual) or rewrite the session's existing replacement, switch the session's plan to it, and publish, all in one transaction with the execution update. No feasible plan: nothing saved, `activeFeasible: false`, retry next lap.
    - Pit measurement: on out-lap completion compute and store `PitStopMeasurement` and attach it to the stop.
11. Persistence: migration v98, table `race_plan_executions` (session_id PK → sessions, plan_id, original_plan_id, plan_updated_at, execution_revision, state JSON, updated_at) and nullable `derived_from` JSON on the race plan row, queried from `server/session-race-plan-queries.ts`. State is reloaded on boot.
12. Routes in `server/race-plan-routes.ts` and `server/session-strategy-routes.ts`: pace evidence, optimize (optional `sessionId`), execution, adopt (409 on stale `executionRevision` or `planUpdatedAt`, rewrite per the contract's Adopt rule in one transaction). Live changes go out as the `race-strategy-snapshot` push (P5), not a notice. Selecting the original plan again uses the existing session plan selection route and marks the causing event handled.
13. Race Strategist agent (`packages/assistant/src/mastra/agents/race-strategist.ts`, tools in `apps/backend/src/mastra/tools/race-strategist.ts`): its plan-generation tool calls `optimizeRacePlan` so AI and planner agree.

### P4 — Docs

14. `UNRELEASED.md` feature note; driver guide for race plans and pit-time settings in `user-docs/`, indexed in `user-docs/README.md`.

### P5 — Pit-lane entries, damage, published state and events (C19–C25)

- **Pit-lane entries and tyre changes** (C19): `server/race-plan-execution.ts` classifies every pit-lane entry as pit stop, drive-through or stop-go per the contract and stores it (`pit_lane_entries`, in the v98 migration with `race_plan_executions`). `tyresChanged` per wheel uses wear drop, compound change and the sim's tyre age or set id where it reports one; `null` when it cannot tell. Unchanged wheels keep their tyre age in the state passed to `optimizeRacePlan`. Penalty-pass laps are excluded from pace cells and the pit-time model.
- **Damage** (C20): `server/damage-cost.ts` reads the native damage channels already decoded for F1, ACC, AC Evo, AMS2 and LMU, measures cost per lap against the pace model, and feeds `optimizeRacePlan` (per-lap cost until repair, `repairAtStop`, repair time by source). `LapConditions` gains a `damaged` flag (same v97 table) and the pace fit skips flagged laps. Settings gain a per-game repair-time fallback.
- **Published state** (C21, C22): `server/race-strategy-snapshot.ts` builds `RaceStrategySnapshot` from stored state only, with a per-session `revision`. During live racing the server computes all plan values and pushes the whole snapshot through the existing `WsAdapter` as `race-strategy-snapshot` on each change, coalesced to the latest, and sends the current one to a client on connect. `GET /api/race-strategy/snapshot` in `server/session-strategy-routes.ts` serves finished sessions. Agent tool `get_race_strategy_snapshot` in `apps/backend/src/mastra/tools/race-strategist.ts` calls the same builder and is exported for the race engineer to attach later. Building and pushing stay off the ingest path and the 30 Hz broadcast, inside the Q11 limits. Tests use `CapturingWsAdapter` to assert one push per change and increasing revisions.
- **Base branch**: P5's event work starts from `Snazzie/add-crewchief-style-opponent-lap-pace-announceme-3` (or main once it has merged). Nothing here copies or replaces its trigger catalogue, runtime queue, renderer or WebSocket contracts.
- **Race strategy events** (C23): `packages/race-strategy/server/strategy-events.ts` stores typed events in the same transaction as the state change that causes them (`race_strategy_events` table in a new v99 migration, with a dedupe key so replay and restart cannot duplicate). Values only, no display text. They are part of the snapshot builder.
- **Trigger source** (C24): after commit, every newly stored event, with no filtering, becomes a `RaceEngineerTriggerEventV1` draft (`family: "Strategy"`) in a `RaceEngineerTriggerBatchV1` handed to the live `LiveEngineerVoiceEngine.consume` in stored order, through an injected port so `packages/race-strategy` does not import the engine and runs without it. Off the ingest path.
- **New plan line** (C25), in `packages/live-engineer-core`: add `replacement-plan-created` / "New plan created." to `contracts/full-lines.json`, let `renderRaceEngineerEvent` render it by its general rule, generate the clip with `scripts/live-engineer/generate-live-engineer-v3.py`, bump `contracts/audio-catalog-version.json`, and extend the renderer and audio-catalog tests. L20–L22, Q19 and Q20 are table-driven and replay tests with `CapturingWsAdapter` and an isolated database.
- **Keys with no line stay silent** (C24, C25): `renderRaceEngineerEvent` builds a clip id from any event key by its general rule, so confirm (and if needed make) it return nothing for a key with no entry in the line catalogue, with a renderer test over every strategy event key. Without this, unlisted strategy events could produce callouts with missing clips.
- **No pit-lane hold for the new plan line** (C25): the engine has a context check that treats pit status and pit road as ineligible (`currentContextEligible` in `live-engineer-voice-engine.ts`). Confirm whether it applies to `Strategy` trigger events; if it does, exempt `replacement-plan-created` so it is selected and emitted in the pit lane, with an engine test that feeds the event under pit context and expects the callout and voice line.

## Edge cases owned

All rows of the contract's Edge cases table; handling and E2E mapping as listed there. Mixed-compound laps are covered by the pace-fit unit test.

## Verification

- Unit tests only where E2E cannot reach cheaply: optimiser search (feasibility ordering, margin gate, F1 rule, compound exclusion, cold start, timed race, forecast mapping), the C14 time budget, pace fit weighting and slope identifiability (including mixed-compound exclusion), wetness mapping per game.
- E2E E1–E28 from the contract via Playwright in `packages/race-strategy/test/e2e/`, with new `.riqdump` fixtures for stop one lap early, skipped stop, drive-through, Forza tyre change, partial tyre change, extra stop, mid-stint rain, fuel-infeasible early stop, two off-plan stops, final-lap stop, heavy wear, and F1 forecast. LMU forecast uses the live REST source from `lmu-live-strategy.spec.ts`. Extend `strategy-backfill.spec.ts` for E10. `strategy-recalculation.spec.ts` must pass unchanged.
- Scenario cases S1–S15 and L1–L22 from the contract, as table-driven tests with the reference evidence R: S cases against `optimizeRacePlan` and the optimize route, L cases against `race-plan-execution` with scripted laps and an isolated database. Expected values are the contract's numbers, typed in, not recomputed by the code under test. The optimiser's strategy grouping, labels, tags and pit windows (contract Optimiser section) are covered by S1, S2 and S9; compound fit to race distance, the tyre-limit cap, the conditional F1 two-compound rule and the beyond-measured-age margin by S10–S12. The F1 `minPitStops` default reads `pitStopWindowIdealLap` from the live session (already decoded in `packages/game-f1-2025/src/f1-state.ts`); confirm against a short-race capture that it is 0 when no stop is required before relying on it.
- Quality cases Q1–Q20 from the contract. Backend owns the quality corpus (recorded in P1 so it exists before the models are tuned; it must include stops with fuel only, tyres only and both, and hand-timed stationary times in the fixture notes), the `test/quality/` harness, and the Q7, Q8, Q9, Q11, Q12 and Q15–Q17 app-level runs. Q1–Q4, Q13 and Q14 are measured at the end of P2 and again after P3; a miss blocks the next phase and is fixed in the model, never by loosening the threshold here.
- `bun run typecheck`, `bun run lint`, and `bun test packages/tooling-release/test/changelog.test.ts --timeout 60000` after the `UNRELEASED.md` update.
- Done when every C1–C13 and C15–C25 criterion has passing E2E evidence, C14 a passing timed test, every S and L case its exact output, and every Q1–Q20 case a recorded measured value inside its threshold. A case without its corpus is reported as blocked.

## Verification outcome

Not started.
