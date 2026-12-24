import { workerData } from "node:worker_threads";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { AccReplayReader, accReplayFrames } from "./live-worker-acc-replay";
import { replayFrames, type ReplayPlan } from "./live-worker-replay";
import { runReplayWorker } from "./live-worker-replay-worker";

const plan = (workerData as { plan: ReplayPlan }).plan;
const frames = replayFrames(plan);
const { promise: exhausted, resolve } = Promise.withResolvers<void>();

await runReplayWorker({
  maxPendingFrames: plan.maxPendingFrames,
  readers: {
    get acc() {
      return new AccReplayReader(accReplayFrames({ stride: 1, to: 1_500 }));
    },
    get "ac-evo"() {
      const reader = new ReplayedKunosMemoryReader(frames);
      void reader.exhausted.then(resolve);
      return reader;
    },
  },
}, exhausted);
