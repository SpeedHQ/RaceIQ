import { workerData } from "node:worker_threads";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { replayFrames, type ReplayPlan } from "./live-worker-replay";
import { runReplayWorker } from "./live-worker-replay-worker";

const plan = (workerData as { plan: ReplayPlan }).plan;
const frames = replayFrames(plan);
const { promise: exhausted, resolve } = Promise.withResolvers<void>();

await runReplayWorker({
  maxPendingFrames: plan.maxPendingFrames,
  readers: {
    get "ac-evo"() {
      const reader = new ReplayedKunosMemoryReader(frames);
      void reader.exhausted.then(resolve);
      return reader;
    },
  },
}, exhausted);
