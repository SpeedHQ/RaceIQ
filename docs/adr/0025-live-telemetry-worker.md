---
status: accepted
---
# Run the live telemetry path on its own worker

The game reader, parser, lap detection, frame projection and WebSocket shared the main thread with the API, SQLite queries and background jobs, so any block there froze the overlay and the reader.

Decision: run the unchanged live pipeline in a worker with its own WebSocket. Reads use the worker's own SQLite connection; writes keep going through parent-owned handles ([ADR 0014](0014-parent-owned-startup-worker-sql.md)). While the pipeline waits for a write, the worker shows preview frames built from the newest source frame. Main relays telemetry on `/ws` for clients that cannot reach the live socket. One worker reads every game, because only one session is live at a time and the UDP port must stay open between games. AC Evo moved first; the others followed.

Rationale: moving the whole pipeline keeps recording and lap detection, which share state, on one thread. Splitting them, or running lap detection on both threads during a transition, risks corrupt recordings.

Alternatives: moving only the WebSocket still builds frames on main; moving only database queries leaves every other cause of blocking.

Consequence: an unfinished lap is lost if the worker crashes.

Updated by: [0031](0031-acc-sources-join-on-the-frame-clock.md).

Plans: [contract](../plans/live-telemetry-worker-contract.md), [backend](../plans/live-telemetry-worker-backend-plan.md), [UI](../plans/live-telemetry-worker-ui-plan.md)
