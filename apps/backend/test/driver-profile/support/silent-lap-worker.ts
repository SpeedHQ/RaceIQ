import { parentPort } from "node:worker_threads";

parentPort!.on("message", (message: object) => {
  if ("close" in message) parentPort!.close();
});
