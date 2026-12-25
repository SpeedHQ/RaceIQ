import { runReplayWorker } from "./live-worker-replay-worker";

/** The test sends the datagrams, so this worker never runs out of input by itself. */
await runReplayWorker({}, Promise.withResolvers<void>().promise);
