import { createReplayedAms2MemoryReader } from "./live-worker-ams2-replay";
import { runReplayWorker } from "./live-worker-replay-worker";

const ams2 = createReplayedAms2MemoryReader();

await runReplayWorker({ readers: { ams2 } }, ams2.exhausted);
