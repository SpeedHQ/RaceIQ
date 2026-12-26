# One backend worker pool: plan

ADR: [0027](../adr/0027-lap-worker-pool.md). Backend only: no route, response or UI changes, so there is no UI plan or shared contract.

Status: implemented.

## Outcome

One pool runs all on-demand lap analysis and scene decoding, with a total worker count, a limit per job type and a priority order. Session line spread, setup lap evidence and AI corner coaching move onto it from the main thread.

## Current state

- `apps/backend/src/driver-profile/lap-worker-pool.ts` runs driver profile laps on up to 4 workers. It is first in, first out, and rejects work while recording.
- `packages/lap-replay/server/scene-engine/decode-pool.ts` has up to 4 interactive workers and 1 background worker. Its state belongs to the thread that imports it, so it exists twice:
  - on the main thread for aligned lap sets, semantic replay and personal racing lines
  - inside the scene worker (`packages/lap-replay/server/scene-worker.ts`) for game scene assets
- These paths still decode and analyse on the main thread:
  - `GET /api/laps/review-line-spread` in `packages/session-analyse/server/routes.ts`
  - `loadCleanLapAggregate` in `apps/backend/src/experiments/lap-evidence/aggregate.ts`
  - `bindCornerCoaching` in `apps/backend/src/ai/corner-coaching.ts`

## Scope

In: replacing both pool implementations with one pool, and moving the three main-thread paths onto it.

Out:

- The scene worker itself. It keeps venue indexes and serves scene routes, but sends its decode jobs to the shared pool.
- Long-lived workers: live telemetry, live session capture, startup and recording writers.
- Splitting one request over several workers. The pool improves responsiveness and concurrent requests, not the time of a single line spread, evidence or coaching request.
- Lap comparison, fuel calculator and `/api/laps/:id`.
- User-facing settings for pool limits.

## Design

### Ownership

- The scheduler is its own package, `packages/worker-pool/` (`@raceiq/worker-pool`), because both apps and packages submit jobs. It knows job types and limits, but no job code, and does not depend on `@raceiq/backend-core`. The backend passes in the recording check, track-segment revision and lap invalidation events when it creates the pool.
- The worker entry is `apps/backend/src/worker-pool/entry.ts`. It registers every job and all game adapters.
- Exactly one pool exists, on the main thread. Boot creates it and shutdown closes it.
- The scene worker submits jobs and archive retirement over its existing port to `packages/lap-replay/server/scene-host.ts`, which forwards them. Buffers are transferred on each hop, never copied.

### Configuration

Code constants. Task 1 may change the values.

| Job type | Jobs | Priority | Max at once | While recording |
|---|---|---|---|---|
| `engineer-query` | Race Engineer lap trace, car dynamics | 0 | 1 | run |
| `scene-asset` | Game scene decoders | 0 | 4 | run |
| `lap-replay` | Aligned lap set, semantic replay | 0 | 3 | run |
| `line-spread` | Session line spread | 0 | 3 | run |
| `ai-coaching` | Corner coaching | 1 | 2 | run |
| `lap-evidence` | Setup lap evidence | 1 | 2 | run |
| `racing-line` | Personal racing line | 2 | 1 | run |
| `driver-profile` | Driver profile laps | 2 | 3 | reject |

- Total size is `min(4, max(1, availableParallelism() - 2))`. Six workers raised peak memory by about 20%; four match the old peak at the same speed. `RACEIQ_WORKER_POOL_SIZE` overrides it for benchmarks and must be an integer from 1 to 8; anything else is logged and ignored.
- Each limit is clamped to the total size. Priority 2 types together may use at most size - 1 workers, so one stays available for requests a user is waiting on. With size 1 they may use that worker.
- While recording, at most half the workers, rounded up, may run jobs.

### Scheduling

- A worker runs one job at a time. A free worker takes the eligible job with the lowest priority number; equal priorities run in arrival order.
- A job's effective priority improves by 1 for every 10 seconds it waits. Limits still apply.
- Running jobs are never preempted for priority.
- Crashes, timeouts and job errors are retried once, as the driver profile pool does today.

### Worker state

- Workers keep the telemetry cache used by lap replay jobs. Lap invalidations go to every worker, as the decode pool does today. Driver profile and the three new jobs load with `cacheTelemetry: false`; their cleanup removes only laps they added.
- Archive retirement goes to every worker, including busy ones, which handle it as the decode pool does today.
- Workers with outdated track segments are replaced, and discovered cars and tracks are refreshed before each lap job. Scene jobs skip both.
- Idle workers stop after 2 minutes. That releases cached laps and archive handles without restarting workers between page views.

### Results

- Line spread, evidence, coaching and profile jobs return analysis output only, never `TelemetryPacket[]`.
- The three new jobs always use the pool. The backend keeps up to 128 of their finished results on the main thread and reuses one until a lap it used, a track segment or a corner changes. The key includes each lap's stored recording details, because other worker threads can change a lap without telling the main thread. A result is not kept when a lap could not be read. Workers only compute.
- Callers of scene and replay jobs keep their current error responses.

## Tasks

1. **Baseline.** Add `apps/backend/test/benchmarks/worker-pool.bench.ts`. Record, for unsplit recordings and published bundles: decode, analysis and copy time and longest main-thread stall for the three new paths; aligned lap set and driver profile time; scene load time and asset latency for one installed game; peak memory with all pools busy. **Gate:** if no new path stalls the main thread for more than 50 ms, skip tasks 5 to 7 and report.
2. **Pool.** Build the scheduler, typed protocol and worker entry from the driver profile pool, keeping its retry, timeout, segment refresh and close behaviour. Rename `DriverLapError` to `WorkerJobError` and include the job type.
3. **Driver profile.** Move it to the new pool and delete `driver-profile/lap-worker-{pool,entry,protocol}.ts`. The activity indicator follows only `driver-profile` jobs.
4. **Lap replay jobs.** Move aligned lap sets, semantic replay and racing lines. Replace the `runDecodeJobsInline` test seam with an equivalent on the new pool.
5. **Line spread.** Inject a runner into `createSessionAnalyseRoutes`. Validation stays on the main thread, before a job is queued. Pass the request's abort signal.
6. **Lap evidence.** `loadCleanLapAggregate` keeps its signature and submits a job. Its body moves to `computeCleanLapAggregate`, including the single-lap fallback. Check that its queries are read-only.
7. **Corner coaching.** Run target loading and reference search as one job that returns plain data for the `brake` and `line` cues. Keep the early stop. Remove a rejected job from the per-chat `evidence` map so that the next call can retry.
8. **Scene assets.** Add the relay in the scene worker and `scene-host.ts`, move the scene decoders, then delete `decode-pool.ts` and `decode-worker.ts`. Scene decoding must end up in the shared pool. If median or 95th percentile asset latency is more than 10% worse than task 1, measure direct message ports as well and choose between them. Outcome: the relay adds about 0.4 ms to the median asset and direct result ports about 0.2 ms, so the relay stays because it is simpler.
9. **Build and docs.** Replace old worker paths in `packages/tooling-build/src/build/build.ts`, `packages/tooling-build/src/build/build-stamp.ts`, `packages/tooling-build/src/build/compile-release.ts`, `packages/tooling-data/src/data/seed-fixture-key.ts` and the four `packages/race-strategy/test/e2e` specs that list worker entries. Update `docs/architecture/spectate-view.md`. Leave no re-exports.
10. **Validation.** Run the scenarios below and repeat the benchmark. Add a release note if the numbers support a visible improvement.

Task 2 blocks 3 to 8. Tasks 3 to 7 are independent once the protocol is agreed. Task 8 comes last because it is the riskiest. Each entry path in task 9 changes in the same commit as the task that moves it.

## Acceptance criteria

- **AC1** One pool exists. Total, per-type and priority 2 limits are never exceeded.
- **AC2** Eligible jobs start by effective priority, then arrival order. A waiting background job starts under constant higher-priority load.
- **AC3** Every moved job returns the same result as before for the same input.
- **AC4** Uncached requests on the three new paths cause no main-thread stall over 50 ms on the task 1 fixtures.
- **AC5** While recording, driver profiles are rejected, other jobs complete within the recording limit, and no live packets are lost.
- **AC6** A crash or timeout is retried once, then fails only its own request with an error naming the job type.
- **AC7** Driver profile caching and activity indicator, and the scene and replay error responses, are unchanged.
- **AC8** The compiled Windows build starts pool workers, and shutdown leaves none running.
- **AC9** Aligned lap set time and repeated requests are no more than 10% slower than before. The median scene asset takes at most 0.5 ms longer.
- **AC10** Peak memory with every job type busy is not higher than before.

## Edge cases

| ID | Case | Handling | Criteria |
|---|---|---|---|
| EC1 | Pool size is 1 | All limits clamp to 1; priority and aging still order the queue | AC1, AC2 |
| EC2 | A higher-priority type is at its limit | Start the next eligible job | AC1, AC2 |
| EC3 | Recording starts with jobs running | Abort and reject `driver-profile`; other jobs finish; start nothing new until under the recording limit | AC5 |
| EC4 | Client disconnects or chat is cancelled | Drop a queued job; let a running one finish and discard its result | AC1 |
| EC5 | Lap deleted or reprocessed during a job | Invalidate every worker cache, including busy ones; line spread rechecks that all laps came back | AC3 |
| EC6 | Undecodable or short laps | Keep the current filters and fallbacks inside the job | AC3 |
| EC7 | Track segments edited during a lap job | Discard the result and rerun on a fresh worker | AC3 |
| EC8 | Car or track discovered after a worker started | Refresh identities before the next lap job | AC3 |
| EC9 | Laps from the session being recorded | Read the published live snapshot from the database, as the main thread does | AC3, AC5 |
| EC10 | Game installation changes during scene decoding | Retire handles on every worker; the scene worker's venue generation check still rejects old assets | AC3 |
| EC11 | Scene worker crashes with relayed jobs pending | Drop its queued jobs and discard running results; its replacement starts clean | AC6 |
| EC12 | Shutdown with queued and running jobs | Reject all with `pool-closed`, close database handles, then exit | AC8 |
| EC13 | A burst of scene assets while AI or lap jobs wait | The scene limit leaves workers free when size is above 4; below that, aging lets waiting jobs in | AC2 |
| EC14 | A lap, track segment or corner changes while a job runs or after its result is kept | Do not keep or reuse the result | AC3 |

## End-to-end validation

Move and extend `apps/backend/test/integration/driver-profile/lap-worker-pool.test.ts`. Use real workers, a temporary database and recorded fixtures. Only E1 and E2 use controllable workers, for exact ordering.

| ID | Scenario | Expected | Covers |
|---|---|---|---|
| E1 | Queue mixed types above every limit, for sizes 1, 4 and 6 | Limits hold; start order matches priority and arrival | AC1, AC2, EC1, EC2 |
| E2 | Keep scene and line-spread jobs queued while a coaching job and a driver profile wait | Both start after aging | AC2, EC13 |
| E3 | Request line spread, setup evidence and coaching twice, then again after a lap or corner change, with short and undecodable laps | Output equals the direct computation; only the unchanged repeat skips the pool | AC3, EC6, EC14 |
| E4 | Edit segments, add a discovered car, and delete a lap during jobs | Fresh data is used; line spread returns its existing 400 response | AC3, EC5, EC7, EC8 |
| E5 | Replay a recording through the live pipeline while requesting every job type, including laps of the live session | Profile is rejected, others complete within the limit, and the saved packet count matches a run without requests | AC5, EC3, EC9 |
| E6 | Kill a worker once, kill it twice, and force a timeout | One retry, then an error for that request only | AC6 |
| E7 | Abort one queued and one running request | The queued job never starts; the pool accepts later work | EC4 |
| E8 | Run the existing driver profile, replay route and scene selection tests | Pass, with only imports, error names and the test seam changed | AC3, AC7 |
| E9 | Load a scene through the scene worker, change the installation mid-load, then kill the scene worker mid-load | Assets match the old pool byte for byte; old assets are rejected; the scene loads again | AC3, EC10, EC11 |
| E10 | Start the compiled Windows build with seeded data, open session review and replay, then quit during a request | Both load; no worker is left | AC8, EC12 |
| E11 | Benchmark before and after | Stall, latency and memory limits are met | AC4, AC9, AC10 |
| E12 | Existing Playwright session review, driver profile and lap replay specs | Pass through the real server | AC3, AC7 |

Also run `bun run typecheck`, lint, and the existing coaching and setup engineer tests. Work is complete only when E1 to E12 have been run and pass. Report any that could not be run. E9 needs a synthetic installation fixture; a check against a real installed game is reported separately.

## Risks

- **Scene streaming depends on the main thread.** Relayed jobs wait if the main thread is busy. Task 8 and E11 check this. Direct message ports remain possible if it becomes a problem; keeping a separate scene pool is not an option.
- **Shared failure.** A decoder that crashes a worker now shares workers with lap jobs. One job per worker limits the damage to that job.
- **Larger workers.** Every worker loads all decoders and game adapters. Task 1 and E11 measure start time and memory.
- **Rollback.** Each task is a separate commit. The old decode pool is deleted only after scene latency is within its limit. There are no database changes.
