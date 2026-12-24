import { workerData } from "node:worker_threads";
import { ReplayedKunosMemoryReader } from "@raceiq/test-support/recordings/replayed-kunos-memory-reader";
import { runLiveWorker } from "../../../src/live-worker/worker";
import { REPLAY_CHANNEL, replayFrames, type ReplayPlan } from "./live-worker-replay";

const plan = (workerData as { plan: ReplayPlan }).plan;
const memoryReader = new ReplayedKunosMemoryReader(replayFrames(plan));
const channel = new BroadcastChannel(REPLAY_CHANNEL);
channel.onmessage = ({ data }) => {
  if (data === "crash") setTimeout(() => { throw new Error("replayed crash"); }, 0);
};
void memoryReader.exhausted.then(() => channel.postMessage("exhausted"));
await runLiveWorker({ memoryReader, maxPendingFrames: plan.maxPendingFrames });
