import { workerData } from "node:worker_threads";
import { ReplayedLmuMemoryReader, type LmuReplayPlan } from "./live-worker-lmu-replay";
import { runReplayWorker } from "./live-worker-replay-worker";

const lmu = new ReplayedLmuMemoryReader((workerData as { plan: LmuReplayPlan }).plan);

await runReplayWorker({ readers: { lmu } }, lmu.exhausted);
