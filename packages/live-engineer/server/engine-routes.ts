import { Hono, type Context } from "hono";
import type { LiveEngineerEngineService } from "./engine-service";

function respondStatus(c: Context, service: LiveEngineerEngineService): Response {
  c.header("Cache-Control", "no-store");
  return c.json(service.getStatus());
}

export function createLiveEngineerEngineRoutes(service: LiveEngineerEngineService) {
  return new Hono()
    .get("/api/live-engineer/engine", (c) => respondStatus(c, service))
    .post("/api/live-engineer/engine/install", async (c) => {
      c.header("Cache-Control", "no-store");
      try { return c.json(await service.install()); }
      catch (error) {
        if (error instanceof Error && error.message === "install-in-progress") return c.json({ error: "install-in-progress" }, 409);
        return c.json({ error: "engine-install-failed" }, 500);
      }
    });
}
