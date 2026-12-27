import { parentPort, workerData } from "node:worker_threads";

/** Audio client on its own thread, so it sees packets while the test blocks the main thread. */
const { url } = workerData as { url: string };
const arrivals: number[] = [];
const socket = new WebSocket(url);
socket.binaryType = "arraybuffer";
socket.addEventListener("message", ({ data }) => {
  if (typeof data === "string") socket.send(JSON.stringify({ type: "audio-ready", ready: true }));
  else arrivals.push(performance.now());
});
parentPort!.on("message", () => parentPort!.postMessage(arrivals));
