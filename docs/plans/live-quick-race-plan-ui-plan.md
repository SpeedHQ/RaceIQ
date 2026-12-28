# Live quick race plan — UI plan

Contract: [live-quick-race-plan-contract.md](live-quick-race-plan-contract.md) · Backend: [live-quick-race-plan-backend-plan.md](live-quick-race-plan-backend-plan.md)

## Scope

Owned: `packages/race-strategy/ui/QuickRacePlanDialog.tsx` (new), `PitEstimate.tsx`, `RacePlanPicker.tsx`,
shared helpers extracted from `RaceStrategiesPage.tsx`, client host `generationEvidence`, `apps/client/messages/*.json`.
Excluded: the full Race strategy page generator.

## Tasks and acceptance

| ID | Change | Acceptance |
|---|---|---|
| U1 | Dialog takes game, car, track, PI and session from live telemetry; no selects. Name is automatic (`<track> · <laps> laps`). Capacity prefilled from live fuel capacity. | Opening the dialog mid-session needs no field edits when the game reports capacity and laps. |
| U2 | Race length: laps or minutes; laps prefilled from `timing.totalLaps`. One primary **Generate** button. | Enter only the race length, then generate. |
| U3 | Readiness checklist from `readiness`: fuel, tires, pace rows with lap counts and an action line for each `missing` item. Evidence refetches when a lap completes. | With no data, the checklist states what to drive; after a lap completes it turns ready without reopening. |
| U4 | **Advanced** disclosure: reserve, safety margin, min/max stops, weather. | Collapsed by default. |
| U5 | Results: ranked options. **Use in race** saves and activates the plan in one click and closes the dialog. **Edit details** opens the full planner in the dialog. | Live card shows the plan after Use in race. |

## Edge cases

- No live car/track yet → dialog explains it needs the car on track.
- Fuel capacity unknown → capacity field shown inline as required.
- Time race with no pace → time option disabled with reason.
- Optimizer infeasible (e.g. max stops) → error shown next to the button.

## E2E (Playwright, `race-strategy` project)

Setup: compiled server, send UDP laps for one car/track. Action: open live dashboard → **Generate race plan**.
Expect: the checklist shows missing data before laps, then ready; Generate shows options; Use in race closes
the dialog and the live race plan card shows the plan name. Covers U1–U5 and IA1–IA3.
