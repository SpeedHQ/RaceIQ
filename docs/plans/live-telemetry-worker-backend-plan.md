# Live telemetry worker: backend plan

Contract: [live-telemetry-worker-contract.md](live-telemetry-worker-contract.md). UI: [plan](live-telemetry-worker-ui-plan.md). ADR: [0025](../adr/0025-live-telemetry-worker.md).

## Scope

`apps/backend/src/live-worker/` (host, worker entry, protocol, socket), and the seams it needs in `packages/backend-core/{telemetry,runtime,session-capture,games}`, `packages/db`, `packages/game-ac-evo` and `packages/game-kunos`. Other games are follow-up work.

## Tasks

1. Worker entry that hosts the existing `LiveTelemetryPipeline` and AC Evo reader. Writes use the existing parent-owned lease bridge ([ADR 0014](../adr/0014-parent-owned-startup-worker-sql.md)).
2. Host on main: start with the game, stop on game exit and shutdown, restart with backoff after a crash, mirror session state for API routes and maintenance.
3. Preview frames while the pipeline waits, with a separate parser state.
4. Bounded source queue with one failure report.
5. Ordered lap saves with retry.
6. Live socket and `/ws` relay.
7. Compile entries for the worker.

## Edge cases

| Case | Handling | Criteria |
|---|---|---|
| Main blocked while a session starts | Preview frames continue; queued frames run once the session id arrives | AC1, AC6 |
| Maintenance and recording overlap | The worker takes main's maintenance lock and reports its state before asking for it | AC2, AC5 |
| Worker dies holding a lock or a write | Main releases the lock and rolls the write back | AC3 |
| Session deleted while recording | Forwarded to the worker, which drops ownership | AC5 |
| Settings, active experiment or strategy history change on main | Forwarded to the worker | AC2 |
| Live port cannot be bound | Logged; clients keep the `/ws` relay | AC1, AC7 |

## Verification

Scenarios E1-E7 of the contract, `bun run typecheck`, lint and the existing pipeline tests.
