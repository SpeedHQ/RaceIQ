---
status: accepted
---
# One worker pool for lap analysis and scene decoding

Driver profiles have their own worker pool. A second pool implementation decodes scenes and replay laps, and it runs twice: on the main thread and inside the scene worker. Each pool claims CPU and memory without knowing about the others. Session line spread, setup lap evidence and AI corner coaching have no pool and run on the main thread.

We propose one pool on the main thread for all of this work. It has a total worker count, a limit and priority per job type, and a recording rule per type. The scheduler is its own package with no dependency on backend code. The scene worker keeps its venue indexes and routes but sends its decode jobs through the main thread.

Keeping scene decoding separate was considered. It avoids the extra hop and a larger worker, but leaves pools competing for the same cores, so it was rejected. Scene decoding moves last. If the hop through the main thread is too slow, job data passes directly between the scene worker and pool workers while the main thread keeps scheduling.

Lap analysis jobs return results, never telemetry, because copying decoded packets back would load the main thread again. Finished results are kept on the main thread and reused until their laps or track data change; workers only compute. One request stays one job, so a single analysis request does not become faster.

Plan: [Implementation plan](../plans/lap-worker-pool-plan.md)
