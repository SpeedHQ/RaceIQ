import { workerData } from "node:worker_threads";
import { AccReplayReader, accReplayFrames, type AccReplayPlan } from "./live-worker-acc-replay";
import { runReplayWorker } from "./live-worker-replay-worker";

const frames = accReplayFrames((workerData as { plan: AccReplayPlan }).plan);
const { promise: exhausted, resolve } = Promise.withResolvers<void>();

await runReplayWorker({
  readers: {
    get acc() {
      const reader = new AccReplayReader(frames);
      void reader.exhausted.then(resolve);
      return reader;
    },
  },
}, exhausted);
