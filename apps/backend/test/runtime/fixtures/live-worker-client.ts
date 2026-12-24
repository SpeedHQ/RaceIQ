import { parentPort, workerData } from "node:worker_threads";

/** Dashboard client on its own thread, so a blocked main thread does not hide gaps. */
const main = new WebSocket(`ws://127.0.0.1:${(workerData as { port: number }).port}/ws`);
const frames: { at: number; live: boolean; sequence: number; streamId: string; liveIssues: boolean }[] = [];

function record(raw: unknown, live: boolean): void {
  const message = JSON.parse(String(raw));
  if (message.type === "telemetry-frame") {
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
/** Times this almost idle thread did not run: a starved test machine stops every thread, a stuck live worker does not. */
const pauses: { from: number; to: number }[] = [];
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  if (now - lastTick > 25) pauses.push({ from: lastTick, to: now });
  lastTick = now;
}, 5);
parentPort!.on("message", () => parentPort!.postMessage({ type: "frames", frames: frames.splice(0), pauses: pauses.splice(0) }));
