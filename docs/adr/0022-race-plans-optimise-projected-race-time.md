---
status: accepted
---
# Race plans optimise projected race time

Race plans have been generated as the fewest stops that respect fuel, energy and tyre limits. Drivers race to win, so the fewest stops is the wrong goal whenever an extra stop, a different compound or lighter fuel loads would finish sooner.

Decision: plans are ranked by feasibility first (reach the finish), then projected race time, then compound. Projected race time comes from a lap pace model fitted to the driver's past laps (compound, tyre wear, fuel load, wetness), plus measured pit-lane loss and service time for every stop. An extra stop must beat the projection margin. The same pure optimiser serves the planner, live recalculation and the Race Strategist. Per-lap conditions live in SQLite and are backfilled in the background. When pace evidence is missing, the planner falls back to fewest stops and says so.

Rationale: one objective across planner and live view avoids conflicting advice. Feasibility as a hard first rule keeps an aggressive plan from running dry. Per-lap summary rows keep queries small enough that SQLite suffices, so no second store ships in the binary.

Alternatives: keep fewest stops (simple, but leaves time on the table); DuckDB for analytics (unneeded at per-lap volume, adds a native store).

Consequences:

- Going off plan mid-race (stop more than a lap from plan, skipped or extra stop, wrong tyres, plan no longer feasible) creates a replacement plan automatically and switches the session to it. The saved original is never rewritten; a faster plan found while the driver is on plan stays a suggestion until adopted.
- Every pit stop stores its in-lap loss, out-lap loss and stationary time against a reference lap, so pit loss is learned per car and track rather than assumed.
- `generateRacePlanStints` remains only as the cold-start fallback.
- The planner's existing recalculation from recent sessions stays as it is; "recalculated plan" now names the live plan only.
- Plan-level `weather` keeps selecting rate evidence; per-stint expected conditions are added beside it, and the wetness bucket projects onto the existing dry/wet/unknown category.
- Wear and fuel effects on pace are often inseparable in one driver's laps, so the fuel term is fitted only when the data separates them.
- F1 and ACC forecasts need new capture fields; older recordings carry none.
- Two new tables and one execution-state table are added by migration; past laps gain pace data only where raw frames were stored.
- Plans carry optional minimum and maximum pit stops as hard limits; penalty passes (drive-through, stop-go) are recorded apart from pit stops and never count as stops.
- Damage the sim reports is costed in seconds per lap from measured pace and weighed against repair time; laps driven with damage never enter pace evidence.
- All strategy values are published in one strategy snapshot (WebSocket push, route, agent tool) so the race engineer reads the same numbers as the UI.
- Strategy changes are recorded as strategy events and sent as `Strategy` trigger events to the race engineer's central trigger and callout engine (from the race engineer branch, merged first); strategy adds no event or speech system of its own.

Plan: [Contract](../plans/race-time-strategy-contract.md), [backend](../plans/race-time-strategy-backend-plan.md), [UI](../plans/race-time-strategy-ui-plan.md)
