import { workerData } from "node:worker_threads";
import { ReplayedLmuMemoryReader, type LmuReplayPlan } from "./live-worker-lmu-replay";
import { runReplayWorker } from "./live-worker-replay-worker";

const { plan } = workerData as { plan: LmuReplayPlan };
const lmu = new ReplayedLmuMemoryReader(plan);

await runReplayWorker({ readers: { lmu }, maxPendingBytes: plan.maxPendingBytes }, lmu.exhausted);
