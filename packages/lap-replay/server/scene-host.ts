import { Worker } from "node:worker_threads";
import { Hono } from "hono";
import { AC_EVO_FREE_ROAM_MAPS } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { getTimeAttackRouteIds } from "@raceiq/db/time-attack-queries";
import { Effect } from "effect";
import { retireWorkerArchives, runWorkerJobWithBuffers } from "@raceiq/worker-pool/client";
import { errorMessage, WorkerJobError, type WorkerJobOutput, type WorkerJobToken } from "@raceiq/worker-pool/job";

export type SceneHostMessage =
  | { type: "request"; seq: number; path: string; body?: string }
  | { type: "job-result"; id: number; output: WorkerJobOutput<unknown> }
  | { type: "job-error"; id: number; error: WorkerJobFailure };
export type SceneWorkerMessage =
  | { type: "reply"; seq: number; status: number; headers: [string, string][]; body: ArrayBuffer }
  | { type: "job"; id: number; token: WorkerJobToken<unknown, unknown>; input: unknown }
  | { type: "retire" };
type WorkerJobFailure = Pick<WorkerJobError, "jobType" | "jobName" | "reason" | "message">;

let active: ReturnType<typeof start> | undefined;

function jobFailure(token: WorkerJobToken<unknown, unknown>, cause: unknown): WorkerJobFailure {
  if (cause instanceof WorkerJobError) {
    const { jobType, jobName, reason, message } = cause;
    return { jobType, jobName, reason, message };
  }
  return { jobType: token.type, jobName: token.name, reason: "worker-failed", message: errorMessage(cause) };
}

function start() {
  const compiled = import.meta.dir.startsWith("/$bunfs") || import.meta.dir.includes("~BUN");
  const worker = new Worker(compiled ? "./packages/lap-replay/server/scene-worker.ts" : new URL("./scene-worker.ts", import.meta.url));
  const pending = new Map<number, ReturnType<typeof Promise.withResolvers<Response>>>();
  const jobs = new Set<Promise<void>>();
  /** Aborted once the worker is gone: its queued jobs are dropped and running results discarded. */
  const gone = new AbortController();
  let seq = 0;
  const post = (message: SceneHostMessage, transfer?: ArrayBuffer[]) => worker.postMessage(message, transfer);
  const unrefWhenIdle = () => { if (!pending.size && !jobs.size) worker.unref(); };

  function relay(id: number, token: WorkerJobToken<unknown, unknown>, input: unknown): void {
    worker.ref();
    const job: Promise<void> = Effect.runPromise(Effect.tryPromise({
      try: () => runWorkerJobWithBuffers(token, input, { signal: gone.signal }),
      catch: (cause) => jobFailure(token, cause),
    }).pipe(Effect.match({
      onSuccess: (output) => { if (!gone.signal.aborted) post({ type: "job-result", id, output }, output.buffers); },
      onFailure: (error) => { if (!gone.signal.aborted) post({ type: "job-error", id, error }); },
    }))).finally(() => {
      jobs.delete(job);
      unrefWhenIdle();
    });
    jobs.add(job);
  }

  /** The pool may start a queued job after the retirement, so retire again once the jobs ahead of it settle. */
  function retire(): void {
    retireWorkerArchives();
    if (jobs.size) void Promise.all(jobs).then(retireWorkerArchives);
  }

  const host = { request(path: string, body?: string) {
    worker.ref();
    const result = Promise.withResolvers<Response>();
    post({ type: "request", seq: ++seq, path, body });
    pending.set(seq, result);
    return result.promise;
  } };
  function closed(reason: Error) {
    if (active === host) active = undefined;
    gone.abort();
    for (const request of pending.values()) request.reject(reason);
    pending.clear();
  }
  worker.once("error", closed);
  worker.once("exit", () => closed(new Error("Scene worker exited")));
  worker.on("message", (message: SceneWorkerMessage) => {
    if (message.type === "job") return relay(message.id, message.token, message.input);
    if (message.type === "retire") return retire();
    const request = pending.get(message.seq);
    if (!request) return;
    pending.delete(message.seq);
    request.resolve(new Response(message.status === 204 ? null : message.body, { status: message.status, headers: message.headers }));
    unrefWhenIdle();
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
  .get("/api/replay/:source{(?:[a-z0-9]+-scene|game-installs)}/*", async c => {
    const url = new URL(c.req.url);
    // The worker has no database: name the routes a free-roam world has recorded runs on, so it indexes only their scenery.
    const freeRoam = url.pathname === "/api/replay/evo-scene/venue"
      ? AC_EVO_FREE_ROAM_MAPS.find(map => map.id === url.searchParams.get("trackId")) : undefined;
    if (freeRoam) {
      try { url.searchParams.set("routeIds", (await getTimeAttackRouteIds(freeRoam.key)).join(",")); }
      catch { return c.json({ error: "Cannot read recorded runs" }, 500, { "Cache-Control": "no-store" }); }
    }
    try { return await sceneRequest(url.pathname + url.search); }
    catch { return c.json({ error: "Scene worker unavailable" }, 503, { "Cache-Control": "no-store" }); }
  })
  .put("/api/replay/game-installs/:game", async c => {
    try { return await sceneRequest(new URL(c.req.url).pathname, await c.req.text()); }
    catch { return c.json({ error: "Scene worker unavailable" }, 503, { "Cache-Control": "no-store" }); }
  });
