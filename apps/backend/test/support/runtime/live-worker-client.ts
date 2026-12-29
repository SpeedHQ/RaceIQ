import { parentPort, workerData } from "node:worker_threads";

/** Dashboard client on its own thread, so a blocked main thread does not hide gaps. */
const { port, newFrames } = workerData as { port: number; newFrames: Int32Array };
const main = new WebSocket(`ws://127.0.0.1:${port}/ws`);
let newest = { streamId: "", sequence: -1 };
const frames: { at: number; live: boolean; sequence: number; streamId: string; liveIssues: boolean }[] = [];

function record(raw: unknown, live: boolean): void {
  const message = JSON.parse(String(raw));
  if (message.type === "telemetry-frame") {
    // The worker repeats its last frame on every tick, so only a later one shows that telemetry flows.
    if (live && (message.streamId !== newest.streamId || message.sequence > newest.sequence)) {
      newest = { streamId: message.streamId, sequence: message.sequence };
      Atomics.add(newFrames, 0, 1);
      Atomics.notify(newFrames, 0);
    }
    frames.push({ at: Date.now(), live, sequence: message.sequence, streamId: message.streamId, liveIssues: message.context?.liveIssues !== undefined });
  } else if (message.type === "live-socket" && message.port) {
    const live = new WebSocket(`ws://127.0.0.1:${message.port}/ws`);
    live.onopen = () => main.send(JSON.stringify({ type: "live-socket", attached: true }));
    live.onmessage = ({ data }) => record(data, true);
    live.onclose = () => main.send(JSON.stringify({ type: "live-socket", attached: false }));
  } else if (message.type === "recording-failed") {
    parentPort!.postMessage(message);
  }
}
main.onopen = () => parentPort!.postMessage({ type: "open" });
main.onmessage = ({ data }) => record(data, false);
parentPort!.on("message", () => parentPort!.postMessage({ type: "frames", frames: frames.splice(0) }));
