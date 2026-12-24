import { parentPort } from "node:worker_threads";
import { Hono } from "hono";
import { evoSceneRoutes } from "./evo-scene-routes";
import { f1SceneRoutes } from "./f1-scene-routes";
import { fmSceneRoutes } from "./fm-scene-routes";
import { gameInstallRoutes } from "./game-install-routes";
import type { SceneRequest, SceneReply } from "./scene-host";

const routes = new Hono().route("/", gameInstallRoutes).route("/", evoSceneRoutes).route("/", f1SceneRoutes).route("/", fmSceneRoutes);
const port = parentPort!;
port.on("message", async ({ seq, path, body: selection }: SceneRequest) => {
  const response = await routes.request(path, selection === undefined ? undefined : { method: "PUT", body: selection });
  const body = await response.arrayBuffer();
  port.postMessage({ seq, status: response.status, headers: [...response.headers], body } satisfies SceneReply, [body]);
});
