---
status: accepted
---
# ACC's two sources join on the frame clock, on one thread

ACC gives the player's telemetry through shared memory and opponents through a separate UDP connection. Opponents were joined to a frame when it was processed, with everything received by then, while the recording kept only what had arrived before the frame. Live output and replay could therefore differ. [Issue 477](https://github.com/SpeedHQ/RaceIQ/issues/477) also asks for one worker per source.

Decision: the live worker owns the join. Each player frame sees exactly the Broadcasting events recorded before it, measured on the frame's clock, and live output and replay apply them with the same function. Both sources stay in the live worker ([ADR 0025](0025-live-telemetry-worker.md)); they do not get their own workers yet.

Rationale: the faults that a driver can see, such as a wrong name beside a timing or opponents that do not return after a lost connection, need no extra thread. ADR 0025 already moved ACC away from the main thread, so separate workers would only protect acquisition from the pipeline's own work.

Alternatives: one worker for each source, with bounded queues to the live worker. It adds two threads and a new shutdown order for a gain that has not been measured.

Consequences: while the live worker is blocked, no shared-memory page is read and those frames are lost. A test in `apps/backend/test/integration/runtime/live-worker-acc.test.ts` measures this when `RACEIQ_ACC_BLOCKED_THREAD=1` is set. Build the workers if the pipeline is found to block long enough to lose frames in real use.
