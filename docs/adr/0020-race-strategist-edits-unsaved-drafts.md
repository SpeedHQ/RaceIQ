---
status: accepted
---
# Race strategist edits only the unsaved planner draft

Drivers want help planning races, but fuel, tire and stint figures must stay exact. Letting a language model compute stints or write saved plans would make wrong numbers durable.

The race strategist edits the planner's unsaved draft through one validated tool, `update_plan_draft`. The server applies typed edit operations to the draft the client posted and returns the result. The planner applies it live, highlights changed fields and offers undo. The deterministic engine computes every stint, fuel and tire figure; the model only chooses inputs and edits. Saving stays a manual driver action. Server and planner share one validation module and one edit engine, so both judge a draft the same way.

Rejected alternatives: proposal cards that the driver must apply (less interactive), and an agent tool that saves plans (persists unreviewed model output).

[Contract](../plans/race-strategist-contract.md) · [Backend plan](../plans/race-strategist-backend-plan.md) · [UI plan](../plans/race-strategist-ui-plan.md)
