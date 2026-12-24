import { parentPort, workerData } from "node:worker_threads";

// Sampled off the main thread: a blocked main thread would miss the peak.
const SAMPLE_INTERVAL_MS = 5;
const peak = new Float64Array(workerData as SharedArrayBuffer);

function sample(): void {
  peak[0] = Math.max(peak[0]!, process.memoryUsage.rss());
}

sample();
setInterval(sample, SAMPLE_INTERVAL_MS);
parentPort!.postMessage("ready");
