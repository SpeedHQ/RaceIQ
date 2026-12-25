import { workerData } from "node:worker_threads";
import { IRacingReplayReader, type IRacingReplayPlan } from "./live-worker-iracing-replay";
import { runReplayWorker } from "./live-worker-replay-worker";

const { plan } = workerData as { plan: IRacingReplayPlan };
const { promise: exhausted, resolve } = Promise.withResolvers<void>();

await runReplayWorker({
  readers: {
    get iracing() {
      const reader = new IRacingReplayReader(plan);
      void reader.exhausted.then(resolve);
      return reader;
    },
  },
}, exhausted);
