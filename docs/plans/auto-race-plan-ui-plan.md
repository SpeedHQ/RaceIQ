# Automatic race plan — UI plan

Contract: [auto-race-plan-contract.md](auto-race-plan-contract.md) · Backend: [auto-race-plan-backend-plan.md](auto-race-plan-backend-plan.md)
ADR: [Automatic race plans](../adr/0023-automatic-race-plans.md)


## Scope

Owned files:

- `packages/race-strategy/ui/{LiveRacePlanPanel,PitEstimate,PlanSummary,GenerationReadinessPanel,SessionRaceStrategy,RacePlanExecutionReview,live-strategy-queries,live-messages}.tsx/ts`.
- The strategy settings section that holds the pit-time fallbacks.
- The client host bindings for `keep`, and `apps/client/messages/*.json`.
- `user-docs/guides/race-plans.md` and `UNRELEASED.md`.

Excluded:

- The full planner page.
- `QuickRacePlanDialog` behaviour, except the button entry point in U4.

The UI reads `snapshot.autoPlan` as-is. It never derives eligibility, lock or readiness itself.

## Tasks and acceptance

| ID | Change | Acceptance |
|---|---|---|
| U1 | No separate panel. When `snapshot.plan` is null, the race plan panel's title row shows short muted status text after the title; an automatic plan shows its **Auto** badge there too. `waiting`: the race-length or capacity reason, else "Measuring fuel and tyres…". `failed`: the optimizer reason; the section's existing plan picker remains the generate entry point. `unavailable`: one line. `disabled`: one line with an inline settings link. | IA1, IA6. The line updates when a lap completes, without a reload. |
| U2 | When `origin === "auto"`, the plan card and `PlanSummary` show an **Auto** badge. `provisional` adds the line "Updates each lap until N measured laps". `locked` drops it. | IA1. The badge and the provisional line match the server state. |
| U3 | **Keep plan** button on an automatic plan calls `keep` with `{ activate: true }`, then invalidates the plan and snapshot queries. The **Auto** badge disappears. A confirmation toast reads "Saved to your plans". | IA4 |
| U4 | **Choose plan** on an automatic plan opens the existing plan picker or quick dialog. Selecting a plan there replaces the automatic one. | IA3. After `replaced`, the card shows the driver's plan with no badge. |
| U5 | Settings: an **Automatic race plan** toggle (`autoRacePlanEnabled`) beside the pit-time fallbacks, with the helper text "Create a plan during races when none is selected." | IA6. The toggle persists across reload. |
| U6 | Session review: `SessionRaceStrategy` and `RacePlanExecutionReview` show the **Auto** badge on automatic plans. | Reviewing a finished race shows Auto. |
| U7 | Copy: add new `en` strings. Translate other locales through one `locale-translator` subagent. Add an "Automatic plan" section to `user-docs/guides/race-plans.md`, and one Features bullet to `UNRELEASED.md`. | Translation and release-notes tests pass. |

## Edge cases

| Case | UI handling |
|---|---|
| `autoPlan` is null (no live session) | Render nothing new. |
| Snapshot arrives before the `keep` mutation resolves | Show the server state; the mutation result invalidates it. |
| `keep` returns 409 (the plan was already replaced) | Show the error inline and refetch the snapshot. |
| Locale strings with lap counts | Use Paraglide messages with parameters; never concatenate strings. |

## E2E

Playwright `race-strategy` project, run against the compiled server. Add a synthetic AC Evo race capture
builder (graphics, physics and static pages from `@raceiq/capture-formats` structs, following
`packages/game-ac-evo/test/integration/ac-evo-session-lifecycle.test.ts`). Set session type, `isTimedRace`,
total laps or time left, `FuelCapacity`, and per-lap fuel and wear. Replay it through the real
pipeline (the existing dev replay or segmented-capture ingest). Data comes from fresh fixtures only.

| Scenario | Setup | Action | Expected | Covers |
|---|---|---|---|---|
| E1 lap race, no history | 10-lap race, no plans | Replay laps 1–6 while watching the live card | Lap 1: Automatic plan waiting with a missing checklist. Then an Auto badge with the provisional line. Lap 5: provisional line gone. The plan library is empty. | IA1, IA7, U1, U2 |
| E2 driver plan wins | Active plan saved for the car and track | Replay 3 laps | Driver plan shown, no Auto badge, no extra plan row | IA2 |
| E3 replace mid-race | E1 at the provisional point | Choose plan, then select the saved plan | Card shows the driver plan; a `plan-switched` event appears in the strategy event list | IA3, U4 |
| E4 keep | E1 at the locked point | Select **Keep plan** | Badge gone; plan listed on the Race strategy page and active for the scope | IA4, U3 |
| E5 timed race | 20-minute timed race | Replay 4 laps | Auto plan in time mode; finish lap shown | IA5 |
| E6 off and not-race | (a) setting off; (b) `hot_stint` session | Replay 3 laps | (a) muted disabled line, no plan; (b) unavailable line, no plan | IA6, U5 |
| E7 review | After E1 completes | Open the session's race strategy review | Auto badge on the plan | U6 |

The backend integration tests cover the failure path (`failed`) and the restart and lock persistence.
They are not repeated in E2E.
