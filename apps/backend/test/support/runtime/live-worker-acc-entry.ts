import { workerData } from "node:worker_threads";
import { AccRealtimeReader, AccReplayReader, accReplayFrames, type AccReplayPlan } from "./live-worker-acc-replay";
import { runReplayWorker } from "./live-worker-replay-worker";

const { plan } = workerData as { plan: AccReplayPlan };
const frames = accReplayFrames(plan);
const { promise: exhausted, resolve } = Promise.withResolvers<void>();

await runReplayWorker({
  readers: {
    get acc() {
      const reader = plan.realtime ? new AccRealtimeReader(frames) : new AccReplayReader(frames);
      void reader.exhausted.then(resolve);
      return reader;
    },
  },
}, exhausted);
