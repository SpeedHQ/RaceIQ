import { removeProcessDirectory } from "../support/upgrade/process";
import { afterAll, beforeAll, expect, test } from "bun:test";
import Database from "libsql";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { createRecording, drivenRows } from "@raceiq/game-iracing/test-support/games/iracing-ibt";
import { createLMUDuckDB } from "@raceiq/game-lmu/test-support/duckdb";
import { convertSeedFramesToSparse } from "@raceiq/tooling-data/data/seed-capture-conversion";
import { containsSparseCaptureFrames, decompressIfGzipSync, iterateSessionCaptureRecords, SESSION_SEGMENT_BOUNDARY, SESSION_SEGMENT_CONTEXT, SESSION_SEGMENT_CONTEXT_END } from "@raceiq/capture-formats/session/framing";
import { readLMUFramesFromBuffer } from "@raceiq/capture-formats/lmu/dump"
import { DASHBOARD_PROCESSOR_VERSION } from "@raceiq/backend-core/db/dashboard-summary-queries";
import { dashboardCarIdentity, dashboardTrackIdentity } from "@raceiq/shared/racing/sessions/dashboard";
import type { GameId } from "@raceiq/shared/games/ids";
import { IRacingIbtReader } from "@raceiq/game-iracing/ibt-reader";
import { navarraIbt } from "@raceiq/test-support/data/navarra-ibt";
import type { CanonicalTelemetryEnvelope, SemanticTelemetryReplay } from "@raceiq/shared/telemetry/replay/contracts";
import type { SyntheticIbtRecording } from "@raceiq/game-iracing/test-support/games/iracing-ibt";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { dashboardLapAttribution } from "@raceiq/shared/dashboard-input";

const ROOT = resolve(import.meta.dir, "../../../..");
const PublicationSchema = z.object({ type: z.enum(["candidatePrepared", "transactionOpen", "beforeCommit", "afterCommit"]), eventId: z.number(), sessionId: z.number() });
type Publication = z.infer<typeof PublicationSchema>;
const ImportedSchema = z.object({ ok: z.boolean().optional(), imported: z.number().optional(), errors: z.array(z.string()).optional(), laps: z.array(z.object({ lapId: z.number(), sessionId: z.number() })).optional() });
const StrategyHistoryEventSchema = z.object({
  type: z.literal("strategy-history-updated"),
  gameId: z.literal("fm-2023"),
  driverKey: z.string().min(1),
  historyRevision: z.number().int().nonnegative(),
});
let binBytes: Uint8Array<ArrayBuffer>;
let ibtBytes: Uint8Array<ArrayBuffer>;
let duckdbBytes: Uint8Array<ArrayBuffer>;
let motecBytes: Uint8Array<ArrayBuffer>;
let fixtureDirectory: string;
beforeAll(async () => {
  fixtureDirectory = mkdtempSync(join(tmpdir(), "raceiq-write-fixtures-"));
  const raw = decompressIfGzipSync(readFileSync(join(ROOT, "packages/game-lmu/test/fixtures/sessions/lmu-real-opponents-grid-2026-10-22.bin.gz")));
  if (!containsSparseCaptureFrames(raw)) throw new Error("LMU grid fixture must be canonical sparse capture");
  binBytes = Uint8Array.from(raw);
  const ibt = createRecording("driven.ibt", drivenRows());
  try { ibtBytes = Uint8Array.from(readFileSync(ibt.path)); } finally { ibt.cleanup(); }
  const duckdb = join(fixtureDirectory, "import.duckdb");
  await createLMUDuckDB(duckdb);
  duckdbBytes = Uint8Array.from(readFileSync(duckdb));
  motecBytes = Uint8Array.from(readFileSync(join(ROOT, "packages/test-fixtures/artifacts/motec/acc-barcelona-porsche-992.zip")));
}, 180_000);
afterAll(() => { if (fixtureDirectory) rmSync(fixtureDirectory, { recursive: true, force: true }); });

type PausedStage = "dashboard" | "replay-stale";
interface Backend {
  api(path: string, init?: RequestInit): Promise<Response>;
  ready(waitForDashboard?: boolean): Promise<void>;
  stage(stage: PausedStage): Promise<{ type: "stageEntered"; stage: PausedStage; eventId: number }>;
  releaseStage(stage: { eventId: number }): Promise<void>;
  pause(type: Publication["type"], sessionId?: number): Promise<void>;
  next(type: Publication["type"]): Promise<Publication>;
  waiting(operation?: string): Promise<void>;
  lifecycle(type: "workerStopping" | "workerStopped" | "workerExited"): Promise<void>;
  release(publication: Publication): Promise<void>;
  resume(): Promise<void>;
  holdPermit(): Promise<void>;
  releasePermit(): Promise<void>;
  checkpoint(sessionId: number): Promise<void>;
  rejectImports(reject: boolean): Promise<void>;
  republish(sessionId: number): Promise<void>;
  command(type: "stopWorker" | "terminateWorker"): Promise<void>;
  reset(): Promise<void>;
  /** Starts the next worker in the same process, as the next app start would, and waits until it reaches the dashboard. */
  restartWorker(): Promise<void>;
  restartWorkerPausedAt(stage: PausedStage): Promise<void>;
  output(): string;
  stop(): Promise<void>;
}

function startBackend(dataDir: string, pausedStage?: PausedStage): Backend {
  const child = Bun.spawn([process.execPath, "--eval", `
    import { MessageChannel } from "node:worker_threads";
    import { bootServer } from "./apps/backend/src/runtime/boot";
    import { startStartupWorker } from "./apps/backend/src/runtime/startup-worker";
    import { getSessionIdHighWater } from "./packages/backend-core/db/session-queries";
    import { withDatabaseWrite } from "./packages/db/write-coordination";
    import { client } from "./packages/db/index";
    import { markDashboardCaptureCheckpoint } from "./packages/backend-core/session-capture/dashboard-processor";
    import { prepareDashboardPublicationCandidate, publishDashboardSession } from "./packages/backend-core/db/dashboard-summary-queries";
    const { port1, port2 } = new MessageChannel();
    const events = [], waiters = [];
    let selected = null, selectedSession = null, selectedStage = process.env.RACEIQ_E2E_PAUSE_STAGE || null, permitRelease = null, permitTask = null;
    const matches = (event, type, operation) => event.type === type && (!operation || (type === "stageEntered" ? event.stage === operation : event.operation === operation));
    port2.on("message", (event) => {
      if (event.eventId && (event.type === "stageEntered" ? event.stage !== selectedStage : event.type !== selected || (selectedSession !== null && event.sessionId !== selectedSession))) {
        port2.postMessage({ type: "release", eventId: event.eventId }); return;
      }
      const index = waiters.findIndex((waiter) => matches(event, waiter.type, waiter.operation));
      if (index < 0) events.push(event);
      else waiters.splice(index, 1)[0].resolve(Response.json(event));
    });
    const control = Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/event") {
        const type = url.searchParams.get("type"), operation = url.searchParams.get("operation");
        const index = events.findIndex((event) => matches(event, type, operation));
        if (index >= 0) return Response.json(events.splice(index, 1)[0]);
        const pending = Promise.withResolvers();
        const waiter = { type, operation, resolve: pending.resolve };
        waiters.push(waiter);
        request.signal.addEventListener("abort", () => { const index = waiters.indexOf(waiter); if (index >= 0) waiters.splice(index, 1); pending.resolve(new Response(null, {status:499})); }, { once: true });
        return pending.promise;
      }
      const body = request.method === "POST" ? await request.json() : {};
      if (url.pathname === "/reset") { selected = null; selectedSession = null; selectedStage = null; events.length = 0; }
      else if (url.pathname === "/restart-worker") {
        selectedStage = body.stage ?? null;
        startStartupWorker(() => {}, () => {}, () => {}, () => {}, port1, await getSessionIdHighWater());
      } else if (url.pathname === "/pause") {
        selected = body.type ?? null; selectedSession = body.sessionId ?? null;
        for (let index = events.length - 1; index >= 0; index--) if (events[index].type === "writeWaiting") events.splice(index, 1);
      } else if (url.pathname === "/release-stage") port2.postMessage({ type: "release", eventId: body.eventId });
      else if (url.pathname === "/release") port2.postMessage({ type: "release", eventId: body.eventId });
      else if (url.pathname === "/resume") { selected = null; selectedSession = null; selectedStage = null; port2.postMessage({ type: "release-all" }); }
      else if (url.pathname === "/command") port2.postMessage({ type: body.type });
      else if (url.pathname === "/checkpoint") await markDashboardCaptureCheckpoint(body.sessionId, true);
      else if (url.pathname === "/reject-imports") await withDatabaseWrite(() => client.execute(body.reject
        ? "CREATE TRIGGER reject_import BEFORE INSERT ON laps BEGIN SELECT RAISE(ABORT,'controlled import failure'); END"
        : "DROP TRIGGER IF EXISTS reject_import"));
      else if (url.pathname === "/republish") {
        const candidate = await prepareDashboardPublicationCandidate(body.sessionId);
        if (!candidate) throw new Error("Publication candidate is missing");
        await publishDashboardSession(candidate);
      }
      else if (url.pathname === "/hold-permit") {
        if (permitTask) return new Response(null, { status:409 });
        const entered = Promise.withResolvers(), release = Promise.withResolvers();
        permitRelease = release.resolve;
        permitTask = withDatabaseWrite(async () => { entered.resolve(); await release.promise; });
        await entered.promise;
      } else if (url.pathname === "/release-permit") { permitRelease?.(); await permitTask; permitTask = null; permitRelease = null; }
      else return new Response(null, { status:404 });
      return new Response(null, { status:204 });
    } });
    const server = await bootServer({ httpPort:0, udpPort:0, recordingGameId:null, testDependencies:{ workerPort:port1 } });
    console.log("[W-E2E] READY " + server.httpServer.port + " " + control.port);
  `], { cwd: ROOT, env: { ...process.env, DATA_DIR: dataDir, NODE_ENV: "test", SERVER_HOST: "127.0.0.1", SERVER_PASSWORD: "", SERVER_ALLOWED_ORIGINS: "", RACEIQ_TEST_MODE: "0", RACEIQ_LIVE_WORKER: "0", DB_IN_MEMORY: "0", RACEIQ_E2E_PAUSE_STAGE: pausedStage ?? "",
    RACEIQ_E2E: "1", RACEIQ_E2E_ONLINE_ORIGIN: "http://127.0.0.1:1", RACEIQ_E2E_AUTH_ORIGIN: "https://127.0.0.1:1", RACEIQ_E2E_AUTH_PUBLISHABLE_KEY: "e2e-loopback-only",
    RACEIQ_LAUNCHER_OPENS_BROWSER: "1", RACEIQ_DISABLE_TRAY: "1",
  }, stdout: "pipe", stderr: "pipe" });
  let output = "";
  let ports: { api: number; control: number } | undefined;
  const ready = Promise.withResolvers<void>();
  const dashboardStarted = Promise.withResolvers<void>();
  let nextDashboardStart = Promise.withResolvers<void>();
  // Failure deadline only; successful readiness comes from the actual worker.
  const startupDeadline = AbortSignal.timeout(30_000);
  const failStartup = () => {
    const error = new Error(`Backend startup did not become ready:\n${output}`);
    ready.reject(error);
    dashboardStarted.reject(error);
  };
  startupDeadline.addEventListener("abort", failStartup, { once: true });
  void Promise.all([ready.promise, dashboardStarted.promise]).finally(() => startupDeadline.removeEventListener("abort", failStartup)).catch(() => {});
  const consume = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    let line = "";
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true });
      output += text;
      const lines = (line + text).split("\n");
      line = lines.pop()!;
      for (const complete of lines) {
        if (!complete.includes("[StartupWorker] Starting dashboard processor")) continue;
        dashboardStarted.resolve();
        nextDashboardStart.resolve();
      }
      if (output.length > 120_000) output = output.slice(-120_000);
      const match = output.match(/\[W-E2E\] READY (\d+) (\d+)/);
      if (match && !ports) { ports = { api:Number(match[1]), control:Number(match[2]) }; ready.resolve(); }
    }
  };
  const drained = Promise.all([consume(child.stdout), consume(child.stderr)]);
  const exited = child.exited.then((code) => {
    const error = new Error(`Backend exited ${code}:\n${output}`);
    if (!ports) ready.reject(error);
    dashboardStarted.reject(error);
    return code;
  });
  let stopPromise: Promise<void> | undefined;
  const control = async (path: string, body: unknown = {}) => {
    await ready.promise;
    const response = await fetch(`http://127.0.0.1:${ports!.control}${path}`, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(180_000) });
    if (response.status !== 204) throw new Error(`Test control ${path} returned ${response.status}: ${output}`);
  };
  const event = async (type: string, operation?: string) => {
    await ready.promise;
    const response = await fetch(`http://127.0.0.1:${ports!.control}/event?type=${type}${operation ? `&operation=${operation}` : ""}`, { signal: AbortSignal.timeout(180_000) }).catch((cause) => {
      throw new Error(`Worker event ${type}${operation ? ` (${operation})` : ""} did not arrive:\n${output}`, { cause });
    });
    if (!response.ok) throw new Error(`Worker event ${type} failed: ${output}`);
    return response.json();
  };
  const api = async (path: string, init?: RequestInit) => {
    await ready.promise;
    return fetch(`http://127.0.0.1:${ports!.api}${path}`, { signal: AbortSignal.timeout(180_000), ...init }).catch((cause) => {
      throw new Error(`Backend request ${path} did not settle:\n${output}`, { cause });
    });
  };
  return {
    api,
    async ready(waitForDashboard = true) {
      await ready.promise;
      const setup = await api("/api/auth/setup", { method:"POST", headers:{"content-type":"application/json"}, body:JSON.stringify({password:null,exposureConfirmed:true}) });
      if (setup.status !== 200 && setup.status !== 409) throw new Error(`Auth setup failed ${setup.status}: ${await setup.text()}\n${output}`);
      if (waitForDashboard) await dashboardStarted.promise;
    },
    stage: async (stage: PausedStage) => z.object({ type:z.literal("stageEntered"), stage:z.enum(["dashboard", "replay-stale"]), eventId:z.number() }).parse(await event("stageEntered", stage)),
    releaseStage: (stage: { eventId: number }) => control("/release-stage", stage),
    pause: (type: Publication["type"], sessionId?: number) => control("/pause", { type, sessionId }),
    next: async (type: Publication["type"]) => PublicationSchema.parse(await event(type)),
    async waiting(operation?: string) { const waiting = z.object({type:z.literal("writeWaiting"),operation:z.string()}).parse(await event("writeWaiting", operation)); if (operation) expect(waiting.operation).toBe(operation); },
    async lifecycle(type: "workerStopping" | "workerStopped" | "workerExited") { expect(z.object({type:z.string()}).parse(await event(type)).type).toBe(type); },
    release: (publication: Publication) => control("/release", { eventId:publication.eventId }),
    resume: () => control("/resume"),
    holdPermit: () => control("/hold-permit"),
    releasePermit: () => control("/release-permit"),
    checkpoint: (sessionId: number) => control("/checkpoint", { sessionId }),
    rejectImports: (reject: boolean) => control("/reject-imports", { reject }),
    republish: (sessionId: number) => control("/republish", { sessionId }),
    command: (type: "stopWorker" | "terminateWorker") => control("/command", { type }),
    reset: () => control("/reset"),
    async restartWorker() {
      nextDashboardStart = Promise.withResolvers<void>();
      await control("/restart-worker");
      await Promise.race([nextDashboardStart.promise, exited.then(() => { throw new Error(`Backend exited while its worker restarted:\n${output}`); })]);
    },
    restartWorkerPausedAt: (stage: PausedStage) => control("/restart-worker", { stage }),
    output: () => output,
    stop() {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        if (child.exitCode === null) {
          if (ports) { await control("/release-permit").catch(() => {}); await control("/resume").catch(() => {}); }
          child.kill("SIGTERM");
        }
        await exited;
        await drained;
      })();
      return stopPromise;
    },
  };
}

test("Online worker serves account state after the startup SQL lease handshake", async () => {
  const directory = mkdtempSync(join(tmpdir(), "raceiq-online-startup-e2e-"));
  const backend = startBackend(directory);
  try {
    await backend.ready();
    const response = await backend.api("/api/online/state");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      service: "offline",
      connection: { status: "signed_out" },
      policy: { status: "unavailable" },
      uploadAllowed: false,
    });
  } finally {
    await backend.stop();
    rmSync(directory, { recursive: true, force: true });
  }
}, 60_000);

async function postFile(backend: Backend, path: string, name: string, bytes: Uint8Array<ArrayBuffer>, fields: Record<string,string> = {}) {
  const body = new FormData();
  body.append("file", new File([bytes], name));
  for (const [key,value] of Object.entries(fields)) body.append(key,value);
  return backend.api(path, { method:"POST", body });
}
async function stagedIbt(backend: Backend, bytes = ibtBytes, fileName = "driven.ibt") {
  const preview = await backend.api("/api/laps/import-ibt/preview", {method:"POST",headers:{"x-file-name":fileName,"x-file-size":String(bytes.byteLength)},body:bytes});
  expect(preview.status).toBe(200);
  const staged = z.object({token:z.string(),preview:z.object({canImport:z.boolean()})}).parse(await preview.json());
  expect(staged.preview.canImport).toBe(true);
  return backend.api("/api/laps/import-ibt/commit", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({token:staged.token,ownership:"mine"})});
}
function scalar(database: InstanceType<typeof Database>, sql: string): number {
  return z.object({n:z.coerce.number()}).parse(database.prepare(sql).get()).n;
}
async function drain(database: InstanceType<typeof Database>) {
  const unsettled = database.prepare(`SELECT
    (SELECT COUNT(*) FROM dashboard_summary_state st LEFT JOIN sessions s ON s.id=st.session_id LEFT JOIN dashboard_session_summaries d ON d.session_id=st.session_id WHERE st.source_revision!=st.published_revision OR st.metadata_dirty!=0 OR st.capture_dirty!=0 OR st.processor_version!=${DASHBOARD_PROCESSOR_VERSION} OR (s.id IS NOT NULL AND (st.deleted!=0 OR d.session_id IS NULL)) OR (s.id IS NULL AND (st.deleted!=1 OR d.session_id IS NOT NULL)))
    + (SELECT COUNT(*) FROM session_capture_split_jobs WHERE status IN ('queued','splitting','verifying','publishing')) n`);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (z.object({ n: z.number() }).parse(unsettled.get()).n === 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Dashboard did not drain source revisions");
}
let fmCapturePromise: ReturnType<typeof convertFmCapture> | undefined;
const fmCapture = () => fmCapturePromise ??= convertFmCapture();
async function convertFmCapture() {
  const raw = decompressIfGzipSync(readFileSync(join(ROOT, "packages/test-fixtures/artifacts/sessions/fm-2023-2026-04-09T21-55-03-186Z.bin.gz")));
  const converted = await convertSeedFramesToSparse("fm-2023", (function* () {
    for (const record of iterateSessionCaptureRecords(raw)) {
      if (record.kind === "frame") yield record.frameTimeMs === undefined ? record.frame : { frame:record.frame, frameTimeMs:record.frameTimeMs };
      else if (record.kind === "segment-boundary") yield SESSION_SEGMENT_BOUNDARY;
      else if (record.kind === "segment-context") yield SESSION_SEGMENT_CONTEXT;
      else if (record.kind === "segment-context-end") yield SESSION_SEGMENT_CONTEXT_END;
    }
  })());
  try { return Uint8Array.from(readFileSync(converted.path)); } finally { converted.cleanup(); }
}
interface SharedApp { directory: string; dataDir: string; backend: Backend; database: InstanceType<typeof Database> }
let shared: SharedApp | undefined;
async function bootApp(pausedStage?: PausedStage): Promise<SharedApp> {
  const directory = mkdtempSync(join(tmpdir(),"raceiq-write-e2e-"));
  const dataDir = join(directory,"data"); mkdirSync(dataDir);
  const backend = startBackend(dataDir, pausedStage);
  try {
    await backend.ready(!pausedStage);
    const database = new Database(join(dataDir,"app.db"));
    database.exec("PRAGMA busy_timeout=5000;");
    return { directory, dataDir, backend, database };
  } catch (error) { await backend.stop(); await removeProcessDirectory(directory); throw error; }
}
async function closeApp(app: SharedApp) {
  await app.backend.stop();
  app.database.close();
  await removeProcessDirectory(app.directory);
}
afterAll(async () => { if (shared) await closeApp(shared); }, 30_000);
/** Runs a test against the shared app. A failed test may leave it paused or without a worker, so the next one boots its own. */
async function withApp(run: (app: SharedApp) => Promise<void>, boot = () => bootApp()) {
  const app = shared ??= await boot();
  try {
    await app.backend.reset();
    await run(app);
  } catch (error) {
    shared = undefined;
    await closeApp(app);
    throw error;
  }
}
type LapFixture = SharedApp & { lap: { lapId: number; sessionId: number } };
async function withLap(run: (fixture: LapFixture) => Promise<void>) {
  await withApp(async (app) => {
    const imported = await stagedIbt(app.backend);
    expect(imported.status).toBe(200);
    const result = ImportedSchema.parse(await imported.json());
    expect(result.imported).toBe(1);
    const lap = result.laps?.[0]; if (!lap) throw new Error("IBT fixture did not persist a lap");
    await drain(app.database);
    await run(Object.assign(app, { lap }));
  });
}
async function dirty(backend: Backend, lap: { lapId: number; sessionId: number }, favorite: boolean) {
  const response = await backend.api(`/api/laps/${lap.lapId}/favorite`,{method:"PATCH",headers:{"content-type":"application/json"},body:JSON.stringify({favorite})});
  expect(response.status).toBe(200);
  // Favorites deliberately do not invalidate summaries; use the real capture producer.
  await backend.checkpoint(lap.sessionId);
}
async function deletion(backend: Backend, sessionId: number) {
  return backend.api("/api/sessions/bulk-delete",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({ids:[sessionId]})});
}
async function publication(backend: Backend, lap: {lapId:number;sessionId:number}, type: Publication["type"], favorite = true) {
  await backend.pause(type,lap.sessionId);
  await dirty(backend,lap,favorite);
  const event = await backend.next(type);
  expect(event.sessionId).toBe(lap.sessionId);
  return event;
}
const SourceLapSchema = z.object({session_id:z.number(),game_id:z.string(),car_id:z.string(),track_id:z.string(),created_at:z.string(),lap_time:z.number(),is_valid:z.number(),
  lap_stints:z.string().nullable(),session_stints:z.string().nullable(),clock_domain:z.string().nullable(),lap_start:z.number().nullable(),lap_end:z.number().nullable()});
type Totals = {lap_count:number;positive_laps:number;valid_laps:number;driven_seconds:number;valid_seconds:number};
function assertSourceTotals(database: InstanceType<typeof Database>) {
  const expected = {sessions:new Map<string,Totals>(),days:new Map<string,Totals>(),months:new Map<string,Totals>(),buckets:new Map<string,Totals>()};
  const add = (map:Map<string,Totals>,key:string,time:number,valid:boolean) => {
    let total=map.get(key); if(!total) {total={lap_count:0,positive_laps:0,valid_laps:0,driven_seconds:0,valid_seconds:0};map.set(key,total);}
    total.lap_count++; if(time>0) {total.positive_laps++;total.driven_seconds+=time;if(valid){total.valid_laps++;total.valid_seconds+=time;}}
  };
  const rows=z.array(SourceLapSchema).parse(database.prepare(`SELECT l.session_id,s.game_id,s.car_id,s.track_id,l.created_at,l.lap_time,l.is_valid,
    l.driver_attribution_stints AS lap_stints,s.driver_attribution_stints AS session_stints,l.source_clock_domain AS clock_domain,
    l.source_lap_start_ms AS lap_start,l.source_lap_end_ms AS lap_end
    FROM laps l JOIN sessions s ON s.id=l.session_id WHERE s.ownership='mine' ORDER BY l.id`).all());
  for(const row of rows) {
    const sessionKey=String(row.session_id);
    if(!expected.sessions.has(sessionKey)) expected.sessions.set(sessionKey,{lap_count:0,positive_laps:0,valid_laps:0,driven_seconds:0,valid_seconds:0});
    if(dashboardLapAttribution(row.lap_stints,row.session_stints,row.clock_domain,row.lap_start,row.lap_end)!=="Self") continue;
    const stamp=Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(row.created_at)?row.created_at:row.created_at.replace(" ","T")+"Z");
    const day=new Date(stamp).toISOString().slice(0,10),car=dashboardCarIdentity(row.game_id as GameId,row.car_id)??"",track=dashboardTrackIdentity(row.game_id as GameId,row.track_id)??"";
    add(expected.sessions,String(row.session_id),row.lap_time,row.is_valid===1);
    add(expected.days,[day,row.game_id,car,track].join("\0"),row.lap_time,row.is_valid===1);
    add(expected.months,[day.slice(0,7),row.game_id,car,track].join("\0"),row.lap_time,row.is_valid===1);
    if(row.lap_time>0) add(expected.buckets,[Math.floor(stamp/900000)*900000,row.game_id].join("\0"),row.lap_time,row.is_valid===1);
  }
  const tables = [
    {table:"dashboard_session_summaries",keys:["session_id"],values:expected.sessions},
    {table:"dashboard_day_entities",keys:["utc_day","game_id","car_key","track_key"],values:expected.days},
    {table:"dashboard_month_entities",keys:["utc_month","game_id","car_key","track_key"],values:expected.months},
    {table:"dashboard_time_buckets",keys:["bucket_start_ms","game_id"],values:expected.buckets},
  ];
  for(const {table,keys,values} of tables) {
    const actual=z.array(z.record(z.string(),z.unknown())).parse(database.prepare(`SELECT * FROM ${table}`).all());
    expect(actual.map(row=>keys.map(key=>String(row[key])).join("\0")).sort()).toEqual([...values.keys()].sort());
    for(const row of actual) {
      const total=values.get(keys.map(key=>String(row[key])).join("\0"))!;
      if(table!=="dashboard_time_buckets") expect(Number(row.lap_count)).toBe(total.lap_count);
      expect(Number(row.positive_laps)).toBe(total.positive_laps);expect(Number(row.valid_laps)).toBe(total.valid_laps);
      expect(Number(row.driven_seconds)).toBeCloseTo(total.driven_seconds,8);expect(Number(row.valid_seconds)).toBeCloseTo(total.valid_seconds,8);
    }
  }
}

test("startup strategy backfill publishes committed history to main WebSocket listeners", async () => {
  const fixture = await fmCapture();
  let socket: WebSocket | undefined;
  let backfillStage: ReturnType<Backend["stage"]> | undefined;
  // The backfill must run in the worker the app itself starts, so this test boots the shared app at that stage.
  if (shared) await closeApp(shared);
  shared = undefined;
  try {
    await withApp(async ({ backend, database }) => {
      const stage = await backfillStage!;
      const root = await backend.api("/");
      socket = new WebSocket(root.url.replace(/^http/, "ws").replace(/\/$/, "") + "/ws");
      const opened = Promise.withResolvers<void>();
      socket.addEventListener("open", () => opened.resolve(), { once: true });
      const failed = Promise.withResolvers<never>();
      socket.addEventListener("error", () => failed.reject(new Error("Main WebSocket connection failed")), { once: true });
      await Promise.race([opened.promise, failed.promise]);
      const imported = await postFile(backend, "/api/laps/import", "fm-backfill.bin", fixture, { ownership: "mine" });
      const importedText = await imported.text();
      if (imported.status !== 200) throw new Error(`Native FM import failed (${imported.status}): ${importedText}`);
      const importedBody = z.object({ laps: z.array(z.object({ sessionId: z.number() })) }).parse(JSON.parse(importedText));
      const sessionId = importedBody.laps[0]?.sessionId;
      if (sessionId === undefined) throw new Error("Native FM import returned no lap session");
      expect(scalar(database, `SELECT COUNT(*) n FROM strategy_stints WHERE session_id=${sessionId}`)).toBe(0);
      const historyEvent = new Promise<z.infer<typeof StrategyHistoryEventSchema>>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error("Strategy history WebSocket notification did not arrive")), 180_000);
        const onMessage = (message: MessageEvent) => {
          let payload: unknown;
          try { payload = JSON.parse(String(message.data)); } catch { return; }
          const parsed = StrategyHistoryEventSchema.safeParse(payload);
          if (!parsed.success) return;
          clearTimeout(timeout);
          socket!.removeEventListener("message", onMessage);
          resolve(parsed.data);
        };
        socket!.addEventListener("message", onMessage);
      });
      await backend.releaseStage(stage);
      const event = await historyEvent;
      const persisted = database.prepare(`
        SELECT COUNT(*) AS stint_count, COUNT(json_extract(payload,'$.algorithmVersion')) AS versioned_count
        FROM strategy_stints WHERE session_id=?
      `).get(sessionId) as { stint_count: number; versioned_count: number };
      const revision = database.prepare("SELECT revision FROM strategy_history_revisions WHERE game_id=? AND driver_key=?").get("fm-2023", event.driverKey) as { revision: number } | undefined;
      expect(persisted.stint_count).toBeGreaterThan(0);
      expect(persisted.versioned_count).toBe(persisted.stint_count);
      expect(revision?.revision).toBe(event.historyRevision);
    }, async () => {
      const app = await bootApp("dashboard");
      backfillStage = app.backend.stage("dashboard");
      await backfillStage;
      return app;
    });
  } finally {
    socket?.close();
  }
}, 60_000);

test("W-E1: stale candidate cannot resurrect a deleted session or double-subtract aggregates",async()=>withLap(async(f)=>{
    const candidate=await publication(f.backend,f.lap,"candidatePrepared");
    expect((await deletion(f.backend,f.lap.sessionId)).status).toBe(200);
    await f.backend.resume();await f.backend.release(candidate);await drain(f.database);
    await f.backend.republish(f.lap.sessionId);
    await f.backend.republish(f.lap.sessionId);
    for (const table of ["dashboard_session_summaries", "dashboard_session_days", "dashboard_session_sectors", "dashboard_session_time_buckets"]) {
      expect(scalar(f.database, `SELECT COUNT(*) n FROM ${table} WHERE session_id=${f.lap.sessionId}`)).toBe(0);
    }
    assertSourceTotals(f.database);
    expect(f.backend.output()).not.toContain("SQLITE_BUSY");
}),180_000);

test("W-E4: raw-source checkpoint invalidates a prepared candidate before publication", async () => withLap(async (f) => {
    const candidate = await publication(f.backend, f.lap, "candidatePrepared");
    const before = z.object({ source_revision: z.number(), published_revision: z.number() }).parse(f.database.prepare("SELECT source_revision,published_revision FROM dashboard_summary_state WHERE session_id=?").get(f.lap.sessionId));
    await dirty(f.backend, f.lap, false);
    await f.backend.checkpoint(f.lap.sessionId);
    const changed = z.object({ source_revision: z.number() }).parse(f.database.prepare("SELECT source_revision FROM dashboard_summary_state WHERE session_id=?").get(f.lap.sessionId));
    expect(changed.source_revision).toBeGreaterThan(before.source_revision);
    await f.backend.pause("beforeCommit", f.lap.sessionId);
    await f.backend.release(candidate);
    const fresh = await f.backend.next("beforeCommit");
    expect(z.object({ published_revision: z.number() }).parse(f.database.prepare("SELECT published_revision FROM dashboard_summary_state WHERE session_id=?").get(f.lap.sessionId)).published_revision).toBe(before.published_revision);
    await f.backend.resume();
    await f.backend.release(fresh);
    await drain(f.database);
    const settled = z.object({ source_revision: z.number(), published_revision: z.number(), capture_dirty: z.number() }).parse(f.database.prepare("SELECT source_revision,published_revision,capture_dirty FROM dashboard_summary_state WHERE session_id=?").get(f.lap.sessionId));
    expect(settled).toEqual({ source_revision: changed.source_revision, published_revision: changed.source_revision, capture_dirty: 0 });
    assertSourceTotals(f.database);
}), 180_000);

test("W-E2/W-E6: deletion waits for real publication; reads retain committed snapshot and bypass permit-only admission",async()=>withLap(async(f)=>{
    await f.backend.holdPermit();
    const read=await f.backend.api("/api/sessions?gameId=iracing",{signal:AbortSignal.timeout(10_000)});expect(read.status).toBe(200);
    expect(z.array(z.object({id:z.number()})).parse(await read.json()).map(row=>row.id)).toContain(f.lap.sessionId);
    await f.backend.releasePermit();
    const candidate=await publication(f.backend,f.lap,"candidatePrepared");
    const from=new Date(Date.now()-86400000).toISOString(),to=new Date(Date.now()+86400000).toISOString();
    const dashboard=`/api/dashboard?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
    const baseline=await (await f.backend.api(dashboard)).json();
    // An uncommitted read would show the held publication as ready.
    expect(z.object({coverage:z.object({pendingSessions:z.number()})}).parse(baseline).coverage.pendingSessions).toBe(1);
    await f.backend.pause("beforeCommit",f.lap.sessionId);await f.backend.release(candidate);
    const commit=await f.backend.next("beforeCommit");
    const snapshot=await f.backend.api(dashboard,{signal:AbortSignal.timeout(10_000)});expect(snapshot.status).toBe(200);expect(await snapshot.json()).toEqual(baseline);
    let settled=false;const pending=deletion(f.backend,f.lap.sessionId).then(value=>{settled=true;return value;});
    await f.backend.waiting("session.delete");expect(settled).toBe(false);
    await f.backend.resume();await f.backend.release(commit);expect((await pending).status).toBe(200);await drain(f.database);
    assertSourceTotals(f.database);expect(f.backend.output()).not.toContain("SQLITE_BUSY");
}),180_000);

for(const format of ["bin","zip","ibt","duckdb","motec"] as const) {
  test(`W-E3/W-E4: ${format} persistence and rollback overlap real worker publication without lost source data`,async()=>withLap(async(f)=>{
    const exported=await f.backend.api(`/api/laps/export-zip?ids=${f.lap.lapId}`);expect(exported.status).toBe(200);
    const zip=Uint8Array.from(new Uint8Array(await exported.arrayBuffer()));
    const runImport=()=>format==="ibt"?stagedIbt(f.backend):format==="zip"?postFile(f.backend,"/api/laps/import-zip","roundtrip.zip",zip,{ownership:"mine"}):format==="motec"?postFile(f.backend,"/api/laps/import-motec","recording.zip",motecBytes,{ownership:"mine",gameId:"acc",carId:"33",trackId:"8"}):postFile(f.backend,"/api/laps/import",format==="bin"?"lmu-spa.bin":"lmu-import.duckdb",format==="bin"?binBytes:duckdbBytes,{ownership:"mine"});
    for(const fail of [false,true]) {
      const before=scalar(f.database,"SELECT COUNT(*) n FROM sessions");
      const lapsBefore=scalar(f.database,"SELECT COUNT(*) n FROM laps");
      if(fail) await f.backend.rejectImports(true);
      const commit=await publication(f.backend,f.lap,"beforeCommit",!fail);
      await f.backend.pause("beforeCommit", f.lap.sessionId);
      let settled=false;const pending=runImport().then(value=>{settled=true;return value;});
      let admittedWait = false;
      await Promise.race([
        f.backend.waiting().then(() => { admittedWait = true; }),
        pending.then(async (response) => { if (!admittedWait) throw new Error(`Import completed before write admission (${response.status}): ${await response.clone().text()}`); }),
      ]);
      expect(settled).toBe(false);
      expect(scalar(f.database,"SELECT COUNT(*) n FROM sessions")).toBe(before);
      await f.backend.resume();await f.backend.release(commit);
      const response=await pending;const body=ImportedSchema.parse(await response.json());
      if(fail) {
        expect(response.ok && body.ok!==false && (body.imported??0)>0 && !(body.errors?.length)).toBe(false);
        expect(scalar(f.database,"SELECT COUNT(*) n FROM sessions")).toBe(before);
        expect(scalar(f.database,"SELECT COUNT(*) n FROM laps")).toBe(lapsBefore);
        await f.backend.rejectImports(false);
      } else {
        expect(response.status).toBe(200);expect(body.ok).not.toBe(false);expect(body.errors??[]).toEqual([]);expect(body.imported).toBeGreaterThan(0);
        expect(body.laps).toHaveLength(body.imported!);
        expect(scalar(f.database,"SELECT COUNT(*) n FROM sessions")).toBe(before + new Set(body.laps!.map((lap) => lap.sessionId)).size);
        expect(scalar(f.database,"SELECT COUNT(*) n FROM laps")).toBe(lapsBefore + body.imported!);
        for (const lap of body.laps!) {
          expect(f.database.prepare("SELECT id AS lapId,session_id AS sessionId FROM laps WHERE id=?").get(lap.lapId)).toMatchObject(lap);
        }
      }
      await drain(f.database);assertSourceTotals(f.database);
    }
    expect(f.backend.output()).not.toContain("SQLITE_BUSY");
  }),600_000);
}


for(const phase of ["beforeCommit","afterCommit"] as const) {
  test(`W-E5: stop at ${phase} reports settled rollback or commit and releases every resource`,async()=>withLap(async(f)=>{
    const old=z.object({published_revision:z.number()}).parse(f.database.prepare("SELECT published_revision FROM dashboard_summary_state WHERE session_id=?").get(f.lap.sessionId)).published_revision;
    await publication(f.backend,f.lap,phase);
    await f.backend.command("stopWorker");await f.backend.lifecycle("workerStopping");await f.backend.lifecycle("workerStopped");await f.backend.lifecycle("workerExited");
    const state=z.object({source_revision:z.number(),published_revision:z.number()}).parse(f.database.prepare("SELECT source_revision,published_revision FROM dashboard_summary_state WHERE session_id=?").get(f.lap.sessionId));
    expect(state.published_revision).toBe(phase==="beforeCommit"?old:state.source_revision);
    expect((await deletion(f.backend,f.lap.sessionId)).status).toBe(200);
    await f.backend.reset();await f.backend.restartWorker();await drain(f.database);assertSourceTotals(f.database);
  }),180_000);
}

for (const action of ["stopWorker", "terminateWorker"] as const) {
  test(`W-E5/W-E7: ${action} while queued cancels the worker's unused grant`, async () => withLap(async (f) => {
    const candidate = await publication(f.backend, f.lap, "candidatePrepared");
    await f.backend.holdPermit();
    await f.backend.pause("beforeCommit", f.lap.sessionId);
    await f.backend.release(candidate);
    await f.backend.waiting("worker");
    await f.backend.command(action);
    if (action === "stopWorker") {
      await f.backend.lifecycle("workerStopping");
      await f.backend.lifecycle("workerStopped");
    }
    await f.backend.lifecycle("workerExited");
    await f.backend.releasePermit();
    expect((await deletion(f.backend, f.lap.sessionId)).status).toBe(200);
    expect(scalar(f.database, `SELECT COUNT(*) n FROM sessions WHERE id=${f.lap.sessionId}`)).toBe(0);
    await f.backend.reset();
    await f.backend.restartWorker();
    await drain(f.database);
    assertSourceTotals(f.database);
    expect(f.backend.output()).not.toContain("SQLITE_BUSY");
  }), 180_000);
}

test("W-E7: worker exit rolls back mutated projections before a queued HTTP deletion acquires ownership",async()=>withLap(async(f)=>{
    const old=z.object({source_revision:z.number()}).parse(f.database.prepare("SELECT source_revision FROM dashboard_session_summaries WHERE session_id=?").get(f.lap.sessionId)).source_revision;
    await publication(f.backend,f.lap,"beforeCommit");
    let settled=false;const pending=deletion(f.backend,f.lap.sessionId).then(value=>{settled=true;return value;});
    await f.backend.waiting("session.delete");expect(settled).toBe(false);
    await f.backend.command("terminateWorker");
    await f.backend.lifecycle("workerExited");
    const deleted = await pending;
    if (deleted.status !== 200) throw new Error(`Queued deletion after worker exit returned ${deleted.status}: ${await deleted.text()}\n${f.backend.output().slice(-12_000)}`);
    expect(z.object({source_revision:z.number()}).parse(f.database.prepare("SELECT source_revision FROM dashboard_session_summaries WHERE session_id=?").get(f.lap.sessionId)).source_revision).toBe(old);
    await f.backend.reset();await f.backend.restartWorker();await drain(f.database);assertSourceTotals(f.database);
    expect(f.backend.output()).not.toContain("SQLITE_BUSY");
}),180_000);
test("stopping during session repair finishes the current session and leaves the rest for the next start", async () => {
  const capture = await fmCapture();
  await withApp(async ({ backend, database, dataDir }) => {
    await backend.command("stopWorker");
    await backend.lifecycle("workerExited");

    const insert = database.prepare("INSERT INTO sessions (game_id, car_id, track_id, raw_file, capture_format_version) VALUES ('fm-2023', '0', '0', ?, 1)");
    const ids = ["first", "second"].map((name) => {
      const path = join(dataDir, `${name}.bin`);
      writeFileSync(path, capture);
      return Number(insert.run(path).lastInsertRowid);
    });
    const repaired = () => z.array(z.object({ repaired: z.number(), laps: z.number() })).parse(database.prepare(
      `SELECT s.lap_detector_version IS NOT NULL AS repaired, (SELECT COUNT(*) FROM laps l WHERE l.session_id=s.id) AS laps FROM sessions s WHERE s.id IN (${ids.join(",")}) ORDER BY s.id`,
    ).all());

    await backend.reset();
    await backend.restartWorkerPausedAt("replay-stale");
    const stage = await backend.stage("replay-stale");
    expect(repaired().map((row) => row.repaired)).toEqual([0, 0]);
    await backend.holdPermit();
    await backend.releaseStage(stage);
    await backend.waiting("worker");
    await backend.command("stopWorker");
    await backend.lifecycle("workerStopping");
    await backend.releasePermit();
    await backend.lifecycle("workerExited");
    const [current, ...deferred] = repaired();
    expect(current!.repaired).toBe(1);
    expect(current!.laps).toBeGreaterThan(0);
    expect(deferred).toEqual([{ repaired: 0, laps: 0 }]);

    await backend.reset();
    await backend.restartWorker();
    const resumed = repaired();
    expect(resumed.map((row) => row.repaired)).toEqual([1, 1]);
    expect(resumed.every((row) => row.laps === current!.laps)).toBe(true);
    await drain(database);
  });
}, 60_000);

test("IBT E1–E5: separate imports retain measured geography and optional brake bias through HTTP replay reload", async () => withLap(async (f) => {
  // Inside lap 1 of the Navarra cut, while turning on both pedals.
  const MEASURED_AT = 198.50000000352702;
  const recordings: SyntheticIbtRecording[] = [];
  const value = (frame: CanonicalTelemetryEnvelope, id: string) => {
    const found = frame.values.find((entry) => entry.semanticId === id);
    if (!found) throw new Error(`Replay omitted requested channel ${id}`);
    return found;
  };
  const replay = async (backend: Backend, lapId: number) => {
    const response = await backend.api(`/api/laps/${lapId}/semantic-telemetry`, { headers: { "X-Game-Id": "iracing" } });
    expect(response.status).toBe(200);
    return await response.json() as SemanticTelemetryReplay;
  };
  const atTime = (body: SemanticTelemetryReplay, seconds: number) => {
    const frame = body.envelopes.find((entry) => value(entry, "timing.current-race-time").value === seconds);
    if (!frame) throw new Error(`Replay omitted SessionTime ${seconds}`);
    return frame;
  };
  const source = (sessionId: number) => {
    const row = z.object({ raw_file: z.string(), source: z.literal("ibt") }).parse(
      f.database.prepare("SELECT raw_file, source FROM sessions WHERE id = ?").get(sessionId),
    );
    expect(row.raw_file).toEndWith(".ibt");
    return readFileSync(row.raw_file);
  };
  const importBytes = async (bytes: Uint8Array<ArrayBuffer>, name: string) => {
    const response = await stagedIbt(f.backend, bytes, name);
    expect(response.status).toBe(200);
    const imported = ImportedSchema.parse(await response.json());
    expect(imported.errors ?? []).toEqual([]);
    if (!imported.laps?.length) throw new Error("Import produced no laps");
    await drain(f.database);
    expect(imported.laps[0]!.sessionId).not.toBe(f.lap.sessionId);
    expect(source(imported.laps[0]!.sessionId).equals(Buffer.from(bytes))).toBe(true);
    return imported.laps;
  };
  const storedColumns = (row: unknown) => {
    // The next boot assigns imported laps to the driver profile.
    const { _metadata, profile_id: _profile, ...columns } = z.record(z.string(), z.unknown()).parse(row);
    return columns;
  };
  try {
    const baselineSession = storedColumns(f.database.prepare("SELECT * FROM sessions WHERE id = ?").get(f.lap.sessionId));
    const baselineLaps = f.database.prepare("SELECT * FROM laps WHERE session_id = ? ORDER BY id").all(f.lap.sessionId).map(storedColumns);
    const baselineSource = source(f.lap.sessionId);
    const baseline = await replay(f.backend, f.lap.lapId);
    for (const id of ["brakes.brake-bias", "motion.latitude", "motion.longitude", "motion.altitude"]) {
      expect(value(atTime(baseline, 50), id)).toMatchObject({ value: null, state: "missing" });
    }
    const biasedLaps: { lapId: number; sessionId: number; middle: number }[] = [];
    for (const middle of [50, NaN]) {
      const rows = drivenRows().map((row) => ({ ...row, brakeBias: row.sessionTime === 50 ? 0 : row.sessionTime === 105 ? 100 : 50 }));
      rows.splice(3, 0, { sessionTime: 75, sessionTick: 4500, speed: 45, lap: 2, lapDistancePct: 0.5, currentLapTime: 30, brakeBias: middle });
      const recording = createRecording(Number.isNaN(middle) ? "invalid-bias.ibt" : "bias.ibt", rows);
      recordings.push(recording);
      const [lap] = await importBytes(new Uint8Array(readFileSync(recording.path)), "bias.ibt");
      biasedLaps.push({ ...lap!, middle });
    }
    const assertBias = (body: SemanticTelemetryReplay, middle: number) => {
      // HTTP intentionally omits provenance; verify the authoritative mapping separately.
      expect(TELEMETRY_CATALOG.variables.find((entry) => entry.id === "brakes.brake-bias")?.games.iracing).toMatchObject({
        kind: "direct", nativeUnit: "%", sources: ["iRacing.dcBrakeBias"],
      });
      for (const [time, expected] of [[50, 0], [75, middle], [105, 100]]) {
        const bias = value(atTime(body, time!), "brakes.brake-bias");
        if (Number.isNaN(expected)) {
          expect(bias.value).toBeNull();
          expect(bias.state).not.toBe("ok");
        } else {
          expect(bias).toMatchObject({ value: expected, unit: "%", state: "ok", freshness: "fresh" });
        }
      }
    };
    for (const lap of biasedLaps) assertBias(await replay(f.backend, lap.lapId), lap.middle);

    const realBytes = navarraIbt(ROOT, "one");
    const realPath = join(f.directory, "navarra.ibt");
    writeFileSync(realPath, realBytes);
    const reader = new IRacingIbtReader(realPath);
    let native: { values: Readonly<Record<string, unknown>> } | null = null;
    try {
      reader.start();
      while (!reader.done) {
        const row = reader.readLatest();
        if (row?.values.SessionTime === MEASURED_AT) { native = row; break; }
      }
    } finally { await reader.stop(); }
    if (!native) throw new Error("Navarra original lacks the measured sample");
    const realLaps = await importBytes(realBytes, "navarra.ibt");
    const assertMeasured = (frame: CanonicalTelemetryEnvelope) => {
      for (const [id, expected] of [
        ["motion.latitude", 42.560223314775854], ["motion.longitude", -2.1634926293821852],
        ["motion.altitude", 422.31048583984375], ["motion.yaw-north", 5.459681987762451],
        ["engine.current-engine-rpm", 5808.541015625], ["timing.current-race-time", MEASURED_AT],
        ["motion.speed", native!.values.Speed], ["motion.yaw", Number(native!.values.Yaw)],
        ["inputs.accel", Math.round(Number(native!.values.Throttle) * 255)],
        ["inputs.brake", Math.round(Number(native!.values.Brake) * 255)],
        ["inputs.steer", Math.round(Math.max(-1, Math.min(1, -Number(native!.values.SteeringWheelAngle) / Math.abs(Number(native!.values.SteeringWheelAngleMax)))) * 127)],
      ] as const) {
        expect(value(frame, id)).toMatchObject({ value: expected, state: "ok", freshness: "fresh" });
      }
      for (const id of [
        "motion.position-x", "motion.position-z", "aero.drs-active",
        "fuel.ers-store-energy", "fuel.ers-deploy-mode", "fuel.ers-deployed", "fuel.ers-harvested",
        "brakes.brake-bias", "brakes.brake-temp", "tires.tire-radius",
        "tire.temperature.surface.representative", "tire.temperature.surface.inner",
        "tire.temperature.surface.middle", "tire.temperature.surface.outer",
        "tire.temperature.core", "tire.temperature.carcass.representative",
      ]) expect(value(frame, id)).toMatchObject({ value: null, state: "missing" });
    };
    expect(realLaps).toHaveLength(1);
    const realLap = realLaps[0]!;
    assertMeasured(atTime(await replay(f.backend, realLap.lapId), MEASURED_AT));
    await drain(f.database);
    // A fresh backend process must reload native values from persisted original bytes.
    await f.backend.stop();
    f.backend = startBackend(f.dataDir);
    await f.backend.ready();
    assertMeasured(atTime(await replay(f.backend, realLap.lapId), MEASURED_AT));
    for (const lap of biasedLaps) assertBias(await replay(f.backend, lap.lapId), lap.middle);
    expect(await replay(f.backend, f.lap.lapId)).toEqual(baseline);
    expect(source(realLap.sessionId).equals(realBytes)).toBe(true);
    expect(storedColumns(f.database.prepare("SELECT * FROM sessions WHERE id = ?").get(f.lap.sessionId))).toEqual(baselineSession);
    expect(f.database.prepare("SELECT * FROM laps WHERE session_id = ? ORDER BY id").all(f.lap.sessionId).map(storedColumns)).toEqual(baselineLaps);
    expect(source(f.lap.sessionId).equals(baselineSource)).toBe(true);
    expect(new Set([f.lap.sessionId, ...biasedLaps.map((lap) => lap.sessionId), realLap.sessionId]).size).toBe(4);
  } finally {
    for (const recording of recordings) recording.cleanup();
  }
}), 60_000);
