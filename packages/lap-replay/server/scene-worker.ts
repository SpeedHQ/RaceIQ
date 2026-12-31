import { parentPort } from "node:worker_threads";
import { Hono } from "hono";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import { WorkerJobError, type WorkerJobOutput, type WorkerJobRunner, type WorkerJobToken } from "@raceiq/worker-pool/job";
import { evoSceneRoutes } from "./evo-scene-routes";
import { f1SceneRoutes } from "./f1-scene-routes";
import { fmSceneRoutes } from "./fm-scene-routes";
import { lmuSceneRoutes } from "./lmu-scene-routes";
import { gameInstallRoutes } from "./game-install-routes";
import type { SceneHostMessage, SceneWorkerMessage } from "./scene-host";

const routes = new Hono().route("/", gameInstallRoutes).route("/", evoSceneRoutes).route("/", f1SceneRoutes).route("/", fmSceneRoutes).route("/", lmuSceneRoutes);
const port = parentPort!;
const post = (message: SceneWorkerMessage, transfer: ArrayBuffer[] = []) => port.postMessage(message, transfer);

// The pool lives on the main thread; this thread submits to it through the scene host.
const jobs = new Map<number, PromiseWithResolvers<WorkerJobOutput<unknown>>>();
let jobId = 0;
installWorkerPool({
  run<Input, Result>(token: WorkerJobToken<Input, Result>, input: Input) {
    const id = ++jobId;
    const job = Promise.withResolvers<WorkerJobOutput<unknown>>();
    jobs.set(id, job);
    post({ type: "job", id, token, input });
    return job.promise as Promise<WorkerJobOutput<Result>>;
  },
  retireArchives: () => post({ type: "retire" }),
} satisfies WorkerJobRunner);

async function reply(seq: number, path: string, selection: string | undefined): Promise<void> {
  const response = await routes.request(path, selection === undefined ? undefined : { method: "PUT", body: selection });
  const body = await response.arrayBuffer();
  post({ type: "reply", seq, status: response.status, headers: [...response.headers], body }, [body]);
}

port.on("message", (message: SceneHostMessage) => {
  if (message.type === "request") {
    void reply(message.seq, message.path, message.body);
    return;
  }
  const job = jobs.get(message.id);
  if (!job) return;
  jobs.delete(message.id);
  if (message.type === "job-result") job.resolve(message.output);
  else job.reject(new WorkerJobError(message.error));
});
