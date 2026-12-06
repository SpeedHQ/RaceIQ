import { Worker } from "node:worker_threads";
import { Hono } from "hono";

export type SceneRequest = { seq: number; path: string; body?: string };
export type SceneReply = { seq: number; status: number; headers: [string, string][]; body: ArrayBuffer };

let active: ReturnType<typeof start> | undefined;

function start() {
  const compiled = import.meta.dir.startsWith("/$bunfs") || import.meta.dir.includes("~BUN");
  const worker = new Worker(compiled ? "./packages/lap-replay/server/scene-worker.ts" : new URL("./scene-worker.ts", import.meta.url));
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<Response>>>();
  let seq = 0;
  const host = { request(path: string, body?: string) {
    worker.ref();
    const result = Promise.withResolvers<Response>();
    worker.postMessage({ seq: ++seq, path, body } satisfies SceneRequest);
    pending.set(seq, result);
    return result.promise;
  } };
  function closed(reason: Error) {
    if (active === host) active = undefined;
    for (const request of pending.values()) request.reject(reason);
    pending.clear();
  }
  worker.once("error", closed);
  worker.once("exit", () => closed(new Error("Scene worker exited")));
  worker.on("message", (reply: SceneReply) => {
    const request = pending.get(reply.seq);
    if (!request) return;
    pending.delete(reply.seq);
    request.resolve(new Response(reply.body, { status: reply.status, headers: reply.headers }));
    if (!pending.size) worker.unref();
  });
  return host;
}

/** Request a local scene-worker route from the main server; starts the worker on first use. */
export function sceneRequest(path: string, body?: string): Promise<Response> {
  return (active ??= start()).request(path, body);
}

// Access checks stay on the dashboard listener. The worker receives only a local
// route, never a caller-supplied network destination or authentication headers.
export const sceneRoutes = new Hono()
  .get("/api/replay/:source{(?:(?:f1|evo)-scene|game-installs)}/*", async c => {
    const url = new URL(c.req.url);
    try { return await sceneRequest(url.pathname + url.search); }
    catch { return c.json({ error: "Scene worker unavailable" }, 503, { "Cache-Control": "no-store" }); }
  })
  .put("/api/replay/game-installs/:game", async c => {
    try { return await sceneRequest(new URL(c.req.url).pathname, await c.req.text()); }
    catch { return c.json({ error: "Scene worker unavailable" }, 503, { "Cache-Control": "no-store" }); }
  });
