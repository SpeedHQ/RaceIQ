# Race Strategist AI contract

ADR: [Race strategist edits only the unsaved planner draft](../adr/0020-race-strategist-edits-unsaved-drafts.md)

Implementation: [UI plan](race-strategist-ui-plan.md) and [backend plan](race-strategist-backend-plan.md). Existing boundaries reused unchanged: [race plan generation](timed-race-strategy-contract.md), [stint evidence](stint-strategy-contract.md), [adherence](strategy-adherence-contract.md). Domain schemas: `packages/race-strategy/contracts/race-plan.ts`.

## Principle

Planning is a shared, interactive surface: the driver and the strategist both edit the same **unsaved** planner draft. The strategist changes values only through `update_plan_draft`, which the server validates and applies to the draft the client posted; the planner applies the result live, highlights it, and offers undo. Nothing is persisted until the driver presses **Save**.

The deterministic engine (`generateRacePlanStints`, the same generator the planner UI uses, with the planner's tire thresholds) computes every stint length, fuel and tire figure. The model chooses inputs and edits; it never supplies a computed number of its own.

## Observable behavior

- S1: The planner shows a **Strategist** panel when AI is configured, for saved plans and for new unsaved plans. AI-unconfigured installs show the existing AI setup prompt.
- S2: Each turn sees the planner's current draft (including unsaved edits), its draft revision, the generation evidence and the combo's recent stint summaries.
- S3: "What if" questions run `simulate_plan` without changing the form. Every quoted stint, stop, fuel or tire figure comes from a tool result or the turn context.
- S4: "Change it" requests run `update_plan_draft`. The planner updates live, highlights changed fields until the driver next edits them, and the chat shows a change list with **Undo**. The plan stays unsaved; the existing dirty indicator and **Save** behave as for manual edits.
- S5: Invalid or infeasible edits leave the form unchanged and return a named reason the model must report.
- S6: If the driver edits the form while a turn is streaming, the strategist's change is not auto-applied; the change list offers **Apply anyway** (rebased onto current form) or dismiss.
- S7: Chat history persists per plan. A new plan's chat moves to the plan on first save. **Clear chat** starts a new thread; deleting a plan deletes its thread.

## Endpoints

All require `X-Game-Id` equal to the draft's `gameId` (else `400 INVALID_RACE_PLAN`).

|Operation|Request|Response|
|---|---|---|
|`GET /api/race-plans/:id/chat?gen=N`|`gen` optional int ≥1|`200 { messages: UIMessage[] }`|
|`POST /api/race-plans/:id/chat`|`{ messages: UIMessage[], draft: RacePlanInput, draftRevision: number }`|`200` AI SDK UI message stream|
|`DELETE /api/race-plans/:id/chat`|none|`204`|
|`GET/POST/DELETE /api/race-plans/drafts/:draftId/chat`|same as above; `draftId` client UUID v4|same|
|`POST /api/race-plans/:id/chat/adopt`|`{ draftId: string }`|`204`; thread `race-plan-draft-<draftId>` becomes `race-plan-<id>`|

`draft` validates against `RacePlanInputSchema` relaxed to allow invalid in-progress stints (`RacePlanDraftSchema`: same fields, stint ordering/total checks reported as issues, not rejected). For saved plans, `gameId`, `carId`, `trackId` must equal the saved row (identity is fixed per plan). `draftRevision` is a client counter that starts at `Date.now()` on planner mount and increases by 1 on every draft change, including strategist applies.

### Errors

|Status|`code`|When|
|---|---|---|
|404|`RACE_PLAN_NOT_FOUND`|Unknown plan id, or adopt with unknown draft thread|
|400|`INVALID_RACE_PLAN`|Draft fails `RacePlanDraftSchema`, identity/header mismatch|
|409|`CHAT_THREAD_EXISTS`|Adopt target plan already has a thread with messages|
|AI unconfigured|Same status/code the lap chat route returns today|Provider missing|

## Tools (model-facing)

### `simulate_plan` (read-only)

```ts
input: {
  generation?: Partial<RacePlanGeneration>;   // merged over the draft's generation
  totalLaps?: number;                         // lap-count races only; int 1..10000
  label?: string;                             // ≤80 chars
}
output:
| { ok: true; simulationId: string /* sim-N */; label: string | null; totalLaps: number;
    generation: RacePlanGeneration; stops: number; stints: StintView[]; rates: PlanningRates }
| { ok: false; reason: "infeasible" | "evidence-unavailable" | "invalid-input"; message: string }

StintView = { stint: number /* 1-based */; startLap: number; endLap: number; laps: number;
              startFuel: number | null; compounds: (string | null)[]; changeTires: boolean }
```

`simulationId` is valid within the current turn only. Simulation mirrors the planner generator, so results equal what the UI would generate.

### `list_stint_history` (read-only)

`{ limit?: 1..20 = 10 }` → `{ ok: true; stints: { sessionId, laps, averageLapSeconds, fuelPerLap, tireWearPerLap[], compounds }[] }` for the draft's combo and weather, newest first; `{ ok: false; reason: "evidence-unavailable"; message }` without evidence.

### `update_plan_draft` (edits the unsaved draft)

```ts
input: { ops: DraftOp[] /* 1..20, applied in order */; summary: string /* ≤200 chars */ }

DraftOp =
| { op: "applySimulation"; simulationId: string }                        // replaces stints + generation
| { op: "setGeneration"; generation: Partial<RacePlanGeneration>; regenerate?: boolean /* default true */ }
| { op: "setTotalLaps"; totalLaps: number }                               // lap-count races
| { op: "setDuration"; durationSeconds: number; averageLapSeconds?: number } // timed races
| { op: "setWeather"; weather: "any" | "dry" | "wet" }
| { op: "setStint"; index: number /* 0-based */; endLap?: number; startFuel?: number | null;
    compounds?: [string|null, string|null, string|null, string|null]; changeTires?: boolean }
| { op: "insertStop"; atLap: number }                                     // splits containing stint
| { op: "removeStop"; stopIndex: number /* 1-based */ }                   // merges stints around stop
| { op: "setNotes"; notes: string }

output:
| { ok: true; editId: string /* uuid */; baseRevision: number; summary: string;
    before: RacePlanInput; draft: RacePlanInput;
    changes: { path: string; from: unknown; to: unknown }[]; baselines: RacePlanBaseline[] }
| { ok: false; opIndex: number | null; reason: "invalid-op" | "infeasible" | "evidence-unavailable" | "unknown-simulation"; message: string }
```

- Ops never touch `name`, `gameId`, `carId`, `trackId`, `pi`, `fuelUnit`.
- `regenerate: true` reruns the engine with the new generation; `false` keeps stints as they are.
- `opIndex` is the failing op; `null` when the final draft fails validation after all ops applied.
- Successive calls in one turn chain: each starts from the previous successful `draft`, and the server increments its turn revision after each successful edit so `baseRevision` of chained edits matches the UI's revision after applying the previous one. All-or-nothing per call.
- `path` uses form field paths (`generation.fuelReserve`, `stints.2.endLap`, `stints`), the same keys the planner uses for field highlighting.
- `baselines` are the evidence baselines the edit relied on; applying an edit adds them to the draft's baselines keyed by source group.
- Validation rules live in `packages/race-strategy/contracts/plan-validation.ts` so server and UI agree.

UI applies `tool-update_plan_draft` output parts; no extra data-part type.

## Edge cases

|Case|Behavior|AC|
|---|---|---|
|Driver edits during stream|Edit card: if `draftHolds(draft, changes, "to")` → applied; else if `baseRevision` === current revision → applied live, highlighted, **Undo** offered; else stale with **Apply anyway**, which writes each changed `path`'s `to` value onto the current form and revalidates with shared `plan-validation.ts`|S6|
|Undo after further edits|Undo writes the edit's `from` values and is enabled only while `draftHolds(draft, changes, "to")`; otherwise disabled|S4|
|Model passes previous-turn `simulationId`|`ok:false reason:unknown-simulation`|S3, S5|
|Op produces invalid stint layout|Whole call rejected, form unchanged|S5|
|`tankFraction` unit|`fuelCapacity > 1`, `startFuel > 1` → `invalid-op`|S5|
|No refuelling game|`startFuel` allowed on stint 1 only; demand over capacity → `infeasible`|S5|
|Time-mode race|`setDuration` recomputes `totalLaps` via `estimateRaceLaps`; last stint `endLap` follows|S4|
|No evidence|`applySimulation`/`regenerate` → `evidence-unavailable`; manual `setStint` ops still work|S5|
|Unsaved new plan with incomplete identity (no car/track)|Panel disabled with "pick car and track first"|S1|
|New plan saved|Client calls adopt once; failure leaves draft thread readable, retried on next open|S7|
|Plan deleted mid-chat|Next POST → 404; panel shows plan-missing state|S7|
|Saved elsewhere while editing|Unchanged from today's planner behavior; strategist edits are ordinary unsaved edits|S4|

## Integration acceptance

- I1: Real route + real tools + scripted model: an `update_plan_draft` with `applySimulation` yields a draft whose stints equal a direct `generateRacePlanStints` call for the same inputs.
- I2: Planner shows those stints live as unsaved; **Save** persists exactly them (`GET /api/race-plans/:id`); **Undo** before save restores the prior values.
- I3: Infeasible scripted edit leaves the form unchanged and shows the reason.
- I4: Edit during stream → not auto-applied; **Apply anyway** produces the merged draft.
- I5: New-plan chat survives first save (history visible under the saved plan).
