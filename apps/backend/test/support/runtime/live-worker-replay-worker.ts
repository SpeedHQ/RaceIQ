import { enqueueRacingLineBuild } from "@raceiq/backend-core/racing-line/worker";
import { runLiveWorker } from "../../../src/live-worker/worker";
import { REPLAY_CHANNEL, WORKER_BLOCK_MS } from "./live-worker-channel";

/** Runs the live worker on replayed input, and crashes it, blocks it or requests a racing line when the test asks. */
export async function runReplayWorker(options: Parameters<typeof runLiveWorker>[0], exhausted: Promise<void>): Promise<void> {
  const channel = new BroadcastChannel(REPLAY_CHANNEL);
  channel.onmessage = ({ data }) => {
    if (data === "crash") setTimeout(() => { throw new Error("replayed crash"); }, 0);
    else if (data === "block") Bun.sleepSync(WORKER_BLOCK_MS);
    else if (data.racingLine) enqueueRacingLineBuild(data.racingLine.gameId, data.racingLine.trackId, data.racingLine.carId);
  };
  void exhausted.then(() => channel.postMessage("exhausted"));
  await runLiveWorker(options);
}
