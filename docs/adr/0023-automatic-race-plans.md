---
status: accepted
---
# Automatic race plans during races

A driver who starts a race without selecting a plan gets only the plan-less pit estimate: no stop schedule, no adherence tracking, no recalculation offers. AC Evo reports the session type, race length, time left and tank capacity live, and the planner already accepts the live stint as evidence.

Decision: when a live race session has no plan and the **Automatic race plan** setting is on, the server generates one after each completed lap from the existing generation evidence and optimiser, and captures it as the session plan. The plan carries `origin: "auto"`, is stored as an ordinary `race_plans` row so execution, recalculation and review work unchanged, but is hidden from plan lists and never becomes the active plan for the car and track. It is regenerated each lap until it locks (five measured laps, the first pit visit, or the first stop window), after which the existing recalculation flow applies. The driver can keep it (promote in place to a normal plan) or pick another plan, which always wins. Only AC Evo classifies race sessions in this change; other games opt in by implementing that classification.

Rationale: reusing the stored-plan path keeps one execution pipeline instead of a parallel ephemeral one. Hiding automatic plans keeps the library to plans the driver chose. Locking stops early, noisy rates from reshuffling the schedule once the driver is committing to it.

Alternatives: an in-memory ephemeral plan (duplicates execution, breaks recalculation and review); setting the automatic plan active for the scope (would silently drive future races).

Plan: [Contract](../plans/auto-race-plan-contract.md), [backend](../plans/auto-race-plan-backend-plan.md), [UI](../plans/auto-race-plan-ui-plan.md)
