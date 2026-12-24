import { runLiveWorker } from "../../../src/live-worker/worker";
import { REPLAY_CHANNEL } from "./live-worker-channel";
import { STARVATION_CHANNEL, watchStarvation } from "./live-worker-starvation";

/** Runs the live worker on replayed input, and crashes it when the test asks. */
export async function runReplayWorker(options: Parameters<typeof runLiveWorker>[0], exhausted: Promise<void>): Promise<void> {
  const channel = new BroadcastChannel(REPLAY_CHANNEL);
  channel.onmessage = ({ data }) => {
    if (data === "crash") setTimeout(() => { throw new Error("replayed crash"); }, 0);
  };
  const starvation = new BroadcastChannel(STARVATION_CHANNEL);
  watchStarvation((interval) => starvation.postMessage(interval));
  void exhausted.then(() => channel.postMessage("exhausted"));
  await runLiveWorker(options);
}
