import { parentPort } from "node:worker_threads";
import { Hono } from "hono";
import { evoSceneRoutes } from "./evo-scene-routes";
import { f1SceneRoutes } from "./f1-scene-routes";
import type { SceneRequest, SceneReply } from "./scene-host";

const routes = new Hono().route("/", evoSceneRoutes).route("/", f1SceneRoutes);
const port = parentPort!;
port.on("message", async ({ seq, path }: SceneRequest) => {
  const response = await routes.request(path);
  const body = await response.arrayBuffer();
  port.postMessage({ seq, status: response.status, headers: [...response.headers], body } satisfies SceneReply, [body]);
});
