import { workerData } from "node:worker_threads";

/** Audio client on its own thread, so it sees packets while the test blocks the main thread. */
const { url, arrived } = workerData as { url: string; arrived: Int32Array };
const socket = new WebSocket(url);
socket.binaryType = "arraybuffer";
socket.addEventListener("message", ({ data }) => {
  if (typeof data === "string") socket.send(JSON.stringify({ type: "audio-ready", ready: true }));
  else {
    Atomics.add(arrived, 0, 1);
    Atomics.notify(arrived, 0);
  }
});
