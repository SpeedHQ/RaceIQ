# Race Strategist UI plan

ADR: [Race strategist edits only the unsaved planner draft](../adr/0020-race-strategist-edits-unsaved-drafts.md)

Contract: [race-strategist-contract.md](race-strategist-contract.md). Parallel: [backend plan](race-strategist-backend-plan.md). Develop against contract-shaped tool-part fixtures; final checks use the real backend. Depends on backend BT2 (`plan-validation.ts`) signature only.

## Scope

Owns: strategist panel beside the planner, live apply of draft edits, field highlighting, edit card with undo / apply anyway, draft revision tracking, new-plan thread adoption, host API, translations, Playwright spec.
Excludes: backend routes/tools/op engine, generation logic, other AI surfaces.

## Files

|Path|Change|
|---|---|
|`packages/race-strategy/contracts/ui-host.ts`|Add chat history/clear/`adoptChat(planId, draftId)` host methods; chat panel slot|
|`apps/client/src/features/race-strategy-host.tsx`|Implement via Hono RPC; pass AI-configured state|
|`packages/race-strategy/ui/RaceStrategyPlanner.tsx`|Use shared `plan-validation.ts`; `draftRevision` counter; `applyStrategistEdit`, `undoStrategistEdit`; highlighted paths (`data-strategist-changed`); merge `edit.baselines` into draft baselines keyed by source group; generate `draftId` for new plans and adopt after first save|
|`packages/race-strategy/ui/StrategistPanel.tsx`|New: chat panel on the plan or draft endpoint with `body={{ draft, draftRevision }}`; renders `tool-update_plan_draft` as an edit card (`strategist-edit`, `data-status` applied / stale / undone, **Undo**, **Apply anyway**, failure reason) and `tool-simulate_plan` as a summary row|
|`apps/client/messages/*.json`|All locales|

## Behavior

- Revision: starts at `Date.now()` on planner mount and increases by 1 on every draft change, including strategist applies. The server increments its turn revision after each successful edit so chained edits carry matching `baseRevision`.
- Edit card: if `draftHolds(draft, changes, "to")` → applied; else if `baseRevision === draftRevision` → apply live, mark dirty, highlight `changes[].path` until the driver edits that field or saves, offer **Undo**; else stale with **Apply anyway**.
- Applying also adds `result.baselines` to the draft baselines keyed by source group.
- **Undo** writes `from` values, enabled only while `draftHolds(draft, changes, "to")`. **Apply anyway** writes `to` values onto the current form. Both are ordinary unsaved edits.
- Panel layout: side column ≥1024px, bottom sheet below; form stays fully editable during streaming.

## Tasks

1. UT1 Host API + slot.
2. UT2 Revision counter + shared validation (no behavior change to manual editing).
3. UT3 Panel states: AI unconfigured, identity incomplete, plan missing, streaming.
4. UT4 Edit card + live apply + highlight + undo + apply anyway (in `StrategistPanel.tsx`).
5. UT5 Simulation summary row.
6. UT6 New-plan draft thread + adopt on first save (retry on next open).
7. UT7 Translations, 44px targets, focus management (focus moves to edit card, not form, on apply; `aria-live` announces "Strategist changed N values").

## Acceptance

|ID|Criterion|Contract|
|---|---|---|
|U1|Panel states correct for configured / unconfigured / incomplete identity / missing plan|S1, S7|
|U2|POST body carries current draft + revision|S2|
|U3|Successful edit applies live, unsaved, highlighted; Save persists|S4, I2|
|U4|Undo restores prior values; disabled with reason after conflicting edits|S4|
|U5|Failed edit: form unchanged, reason shown|S5, I3|
|U6|Edit during stream → not applied; Apply anyway merges|S6, I4|
|U7|New-plan chat visible after first save|S7, I5|
|U8|Manual planner editing unchanged (existing E2E green)|Regression|

## E2E (`packages/race-strategy/test/e2e/race-strategist.spec.ts`, real server + scripted model)

|ID|Setup|Action|Expected|
|---|---|---|---|
|E1|Seeded stints, saved plan|"Try 2 stops"|Stints update live, highlighted, dirty; match engine output (I1)|
|E2|E1|Save, reload|Persisted stints equal edited draft (I2)|
|E3|E1 before save|Undo|Prior stints restored; not dirty if equal to saved|
|E4|No-refuel game, long race|Scripted infeasible edit|Form unchanged, reason shown (I3)|
|E5|Slow scripted stream|Edit fuel reserve mid-stream|Card "not applied"; Apply anyway merges (I4)|
|E6|New plan, car+track picked|Chat, then Save|History shown under saved plan (I5)|
|E7|AI unconfigured; new plan without car|Open planner|Setup prompt; identity-incomplete state|

Existing `race-plan.spec.ts`, `planner-review-fixes.spec.ts`, `strategy-recalculation.spec.ts` must stay green (U8). Run `bun run test:e2e --affected` + `bun run typecheck` after both plans land.
