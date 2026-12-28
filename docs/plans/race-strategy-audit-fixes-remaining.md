# Race strategy audit fixes: remaining work

Contract and acceptance: [audit-fix addendum](race-strategy-contract.md#audit-fixes-2026-12-08) (AF1–AF12). Plans: [UI](race-strategy-ui-plan.md#audit-fixes-2026-12-08), [backend](race-strategy-backend-plan.md#audit-fixes-2026-12-08).

**Status (2026-12-08): complete.** All tasks below are done; results are in the contract's [audit-fix verification](race-strategy-contract.md#audit-fix-verification-2026-12-08).

## State at handoff (2026-12-08)

All 31 audit findings are implemented in the working tree, uncommitted. C9 was left unchanged by decision.

Passing after the last edit:

- `bun run typecheck`: all packages.
- `bun run lint` in `packages/race-strategy`; oxlint on the three touched client files.
- `bun run test:unit` in `packages/race-strategy`: 31 pass.
- `bun run test:integration` in `packages/race-strategy`: 80 pass.
- `bun run i18n:check-keys`: all 15 non-English locales complete.

Not yet proven:

- End-to-end. The only finished Playwright run (40 passed, 2 failed) used a `dist/raceiq` bundle built before these edits; its network trace still shows the old plan-list and all-games session requests. Treat that run as invalid.
- A rebuild plus rerun was started (`bun run build`, then `bun run test:e2e` in `packages/race-strategy`, logs `/tmp/rs-build.log` and `/tmp/rs-e2e2.log`). Its result was not collected.
- No new E2E scenarios exist for AF1–AF12 yet.
- Worker diffs were only spot-reviewed (generator, durable tracker, plan routes, projection).

## Decisions already taken

| Item | Decision |
|---|---|
| C2 | Plan on p95 when a source stint has ≥5 eligible laps, else mean; plus a safety-margin field, default 3%. |
| C1 | Over plan only above the planning rate with a band of `max(margin, 3%)`. Default chosen because the answer was "not sure". |
| C3 | Per-stint "change tires" toggle; wear carries over when off. Generator still emits fresh tires. |
| C5 | No-refuel games report fuel laps remaining; fuel never sets the pit lap or suggests a refuel. |
| C10 | Forza lap counter is 0-based. Corrected in strategy UI through `TelemetryModel.lapNumberBase` on the Forza adapter; parser and saved lap numbers untouched. |

## Remaining tasks

1. **Collect the fresh E2E run.** Read `/tmp/rs-e2e2.log`. If the build failed or the run did not finish, rerun `bun run build`, confirm `dist/raceiq` is newer than the last source edit, then `cd packages/race-strategy && bun run test:e2e`.
2. **Fix E2E failures caused by intended behavior changes.** Expected candidates:
   - `strategy-recalculation.spec.ts` "C1/R1-R3/S1": mixed-compound proposal returned end laps `[10, 24]` where the spec expects `[10, 20, 24]`. First confirm why a stop disappeared: planning on p95 should shorten stints, not lengthen them. If it is a real regression, fix `server/race-plan-recalculation.ts` or `contracts/generate-race-plan.ts`; only if the new rule explains it, recompute the spec's expected values from `planningRate`.
   - `race-plan.spec.ts` "G1 Strategies page selects latest combo evidence": car option `Car #639` missing after a newer session on another car. Recheck on the fresh bundle; if it persists, inspect `ui/catalog-labels.ts` and the `useSessions({ gameId })` path.
   - Specs asserting removed copy: generic invalid-plan line, `(s)` suffix, minutes-only duration, raw car/track ids, Generate button disabled without evidence, native confirm on clear-history, raw setup key and algorithm version in estimate history.
   - `lmu-live-strategy.spec.ts:143` calls `generateRacePlanStints` without the margin; fine unless it compares against UI output generated at 3%.
3. **Add E2E scenarios** through the real app, API and isolated SQLite:
   - `race-plan.spec.ts`: AF1 delete confirm and discard confirm; AF2 duplicate, filter, updated time; AF3 names in rows and planner selects; AF5 per-field errors; AF7 compound shortcuts; AF10 tire carry-over; AF11 one summaries request, one plan request on open, no periodic plan requests, cross-tab update on `race-plans-updated`.
   - `strategy-recalculation.spec.ts`: AF4 capacity prefill and weather change keeping it; AF8 stint length bound at p95 × (1 + margin).
   - `stint-strategy.spec.ts`: AF6 no raw enum, weather code or version text, lap time `m:ss.sss`, pit time as clock; AF9 2% over mean reads within plan; AF12 fuel laps remaining without refuel suggestion.
   - Forza: first lap shows plan position on lap 1 (C10).
4. **Cover gaps reported by workers** with integration tests: `compact=1` estimates return `baseline: null`; `getStrategyStint`; `race-plans-updated` broadcast on create, update, delete, set-active; `getActivePlanFuelReserve` unit mismatch and Forza PI mismatch.
5. **Review the unreviewed diffs** against the contract: `ui/RaceStrategiesPage.tsx`, `ui/RaceStrategyPlanner.tsx`, `ui/strategy-adherence-model.ts`, `ui/StrategyHistory.tsx`, `ui/PitEstimateDialog.tsx`, `server/race-plan-queries.ts`, `server/strategy-queries.ts`. Known loose ends:
   - Planner name error on "pressed Save" never fires because Save is disabled while invalid.
   - `SearchSelect` has no `disabled` or `aria-invalid`; planner wraps it in a disabled fieldset.
   - `race_plan_carried_tires` and `race_plan_tires_carried` are duplicate keys with the same text; keep one.
   - `race_plan_cancel` duplicates `strategy_cancel`; `race_plan_error_name_too_long` duplicates `race_plan_error_name_long`.
   - `race_plan_time_estimate`, `race_plan_duration_minutes`, `race_plan_generate_error`, `race_plan_invalid` may now be unused; remove from all locales and `contracts/messages.ts` if so.
   - `useSaveRacePlan` and `useDeleteRacePlan` keep an unused `gameId` argument.
   - Generate button: worker made it enabled with inline errors when evidence is missing, while an existing spec expects it disabled. Pick one and align spec and code.
   - F1 25 does not show RaceIQ planning at all (spec "F1 keeps its built-in strategy"); confirm the C5 UI changes are reachable for any game, or trim dead branches.
6. **Visual check** of the changed surfaces at desktop and mobile widths: Race strategy page list, generator, planner, live pit panel, estimate history, stint review.
7. **Final gates**, one chained run after the last edit: `bun run typecheck`, package lint, unit, integration, `bun run i18n:check-keys`, `bun test packages/tooling-release/test/unit/changelog.test.ts --timeout 60000`, full race-strategy E2E on a fresh build.
8. **Fallow audit** before committing: `fallow audit --format json --quiet --explain --gate-marker agent`; fix findings introduced by this change.
9. **Commit** the milestone on the current branch once everything above is green. `UNRELEASED.md` is already updated.
10. **Record verification** in the contract's Verification section: commands, pass counts, and anything left unverified.
