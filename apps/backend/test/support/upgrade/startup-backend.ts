import { expect } from "bun:test";
import { removeProcessDirectory } from "./process";
import { ROOT } from "./upgrade-server";

export const COMPLETE = "[SessionRepair] Historical session reconciliation complete:";
export const DEFERRED = "[StartupWorker] Deferred until recording layout migration completes";
export const temporaryDirectories: string[] = [];
export async function removeTemporaryDirectories(): Promise<void> {
  for (const directory of temporaryDirectories.splice(0)) await removeProcessDirectory(directory);
}

export interface StartupBackend {
  ready(): Promise<void>;
  waitFor(marker: string): Promise<void>;
  request(path: string, init?: RequestInit): Promise<Response>;
  organize(): Promise<"success" | "failed">;
  releaseStage(): Promise<void>;
  output(): string;
  stop(): Promise<void>;
}

export function environment(dataDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATA_DIR: dataDir,
    NODE_ENV: "production",
    SERVER_HOST: "127.0.0.1",
    SERVER_PASSWORD: "",
    SERVER_ALLOWED_ORIGINS: "",
    RACEIQ_DISABLE_TRAY: "1",
  };
  delete env.RACEIQ_TEST_MODE;
  delete env.DB_IN_MEMORY;
  delete env.RACEIQ_TEST_DATA_DIR;
  delete env.PW_SEED_SCREENSHOTS;
  delete env.RACEIQ_CLASSIFICATION_TEST_BARRIER;
  delete env.RACEIQ_CLASSIFICATION_TEST_BARRIER_DIR;
  return env;
}

/** What the current test still waits for. A test cut off by its time limit never reaches its own cleanup. */
const unfinished = new Map<object, () => string>();
export function reportUnfinished(): void {
  for (const describe of unfinished.values()) console.error(`[Upgrade] Unfinished when the test ended: ${describe()}`);
  unfinished.clear();
}

export async function command(args: string[], cwd = ROOT, env = process.env) {
  const proc = Bun.spawn(args, { cwd, env, stdout: "pipe", stderr: "pipe" });
  unfinished.set(proc, () => `command ${args.join(" ")}`);
  const [code, stdout, stderr] = await Promise.all([
    proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text(),
  ]);
  unfinished.delete(proc);
  if (code !== 0) throw new Error(`${args.join(" ")} exited ${code}\n${stdout}\n${stderr}`);
  return stdout;
}

export function startBranch(dataDir: string, pauseStage: "replay-stale" | "dashboard" | null = null, udpPort = 0): StartupBackend {
  const proc = Bun.spawn([process.execPath, "--eval", `
    import { captureConsole } from "./packages/backend-core/runtime/logger";
    import { bootServer } from "./apps/backend/src/runtime/boot";
    import { MessageChannel } from "node:worker_threads";
    import { withSessionCaptureMaintenanceLock } from "./packages/backend-core/session-capture/maintenance-lock";
    import { getRecordingStorageActivity } from "./packages/backend-core/session-capture/storage-activity";
    let pausedStage = ${JSON.stringify(pauseStage)};
    let testDependencies;
    let port1;
    if (pausedStage) {
      const channel = new MessageChannel();
      port1 = channel.port1;
      const port2 = channel.port2;
      port1.on("message", async (event) => {
        if (event.type === "stageEntered" && event.stage === pausedStage) {
          const resources = await withSessionCaptureMaintenanceLock(async () => getRecordingStorageActivity());
          console.log("[E2E] Stage resources:", JSON.stringify(resources));
          console.log("[E2E] Stage entered:", event.stage);
          return;
        }
        if (event.type === "stageEntered") console.log("[E2E] Stage entered:", event.stage);
        if (event.eventId) port1.postMessage({ type: "release", eventId: event.eventId });
      });
      testDependencies = { workerPort: port2 };
    }
    let control;
    control = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
      if (new URL(request.url).pathname === "/shutdown") {
        process.emit("message", { type: "shutdown" });
        setTimeout(() => control.stop(), 0);
      } else {
        pausedStage = null;
        port1?.postMessage({ type: "release-all" });
      }
      return new Response(null, { status: 204 });
    } });
    console.log("[E2E] Stage control:", control.port);
    captureConsole();
    const backend = await bootServer({ httpPort: 0, udpPort: ${udpPort}, recordingGameId: null, testDependencies });
    const authSetup = await fetch("http://127.0.0.1:" + backend.httpServer.port + "/api/auth/setup", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: null, exposureConfirmed: true }),
    });
    if (authSetup.status !== 200 && authSetup.status !== 409) throw new Error("Fixture auth setup failed: " + authSetup.status);
    console.log("[E2E] Backend HTTP:", backend.httpServer.port);
  `], { cwd: ROOT, env: environment(dataDir), stdout: "pipe", stderr: "pipe", ipc() {} });
  let output = "";
  unfinished.set(proc, () => `backend, last output:\n${output.slice(-4_000)}`);
  const consume = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    for await (const chunk of stream) {
      output += decoder.decode(chunk, { stream: true });
      if (output.length > 100_000) output = output.slice(-100_000);
    }
  };
  const drained = Promise.all([consume(proc.stdout), consume(proc.stderr)]);
  let exited = false;
  let stopPromise: Promise<void> | null = null;
  void proc.exited.then(() => { exited = true; });
  const waitFor = async (marker: string) => {
    const deadline = Date.now() + 180_000;
    while (!output.includes(marker)) {
      if (exited || Date.now() >= deadline) throw new Error(`Branch startup did not reach ${marker}:\n${output}`);
      await Bun.sleep(10);
    }
  };
  return {
    async request(path, init) {
      await waitFor("[E2E] Backend HTTP:");
      const match = output.match(/\[E2E\] Backend HTTP: (\d+)/);
      if (!match) throw new Error("Backend HTTP port missing");
      return fetch(`http://127.0.0.1:${match[1]}${path}`, init);
    },
    async ready() {
      await waitFor(COMPLETE);
      expect(output).not.toContain("reconciliation failed:");
    },
    waitFor,
    async releaseStage() {
      await waitFor("[E2E] Stage control:");
      const match = output.match(/\[E2E\] Stage control: (\d+)/);
      if (!match) throw new Error("Stage control port missing");
      const response = await fetch(`http://127.0.0.1:${match[1]}`, { method: "POST" });
      expect(response.status).toBe(204);
    },
    async organize() {
      const moveDeadline = Date.now() + 180_000;
      while (Date.now() < moveDeadline) {
        const moveResponse = await this.request("/api/storage/recording-directory");
        if (!moveResponse.ok) throw new Error(`Recording-directory status returned ${moveResponse.status}`);
        const move = await moveResponse.json() as { state: string };
        if (move.state !== "moving") break;
        await Bun.sleep(25);
      }
      let response: Response;
      do {
        response = await this.request("/api/storage/layout-migration", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        if (response.status !== 409) break;
        const body = await response.clone().json() as { code?: string };
        if (body.code !== "MOVE_ACTIVE") break;
        await Bun.sleep(25);
      } while (Date.now() < moveDeadline);
      if (response.status !== 202) throw new Error(`Layout migration returned ${response.status}: ${await response.text()}`);
      const deadline = Date.now() + 180_000;
      while (Date.now() < deadline) {
        const statusResponse = await this.request("/api/storage/layout-migration", { signal: AbortSignal.timeout(Math.max(1, deadline - Date.now())) });
        if (!statusResponse.ok) throw new Error(`Layout status returned ${statusResponse.status}`);
        const result = await statusResponse.json() as { progress: { status: string } };
        if (result.progress.status === "success") return "success";
        if (result.progress.status === "partial" || result.progress.status === "error") return "failed";
        await Bun.sleep(25);
      }
      throw new Error(`Layout migration did not finish:\n${output}`);
    },
    output: () => output,
    stop() {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        if (!exited) {
          // Windows process signals terminate the child without running its shutdown handler.
          const signal = process.platform === "win32" ? "SIGINT" : "SIGTERM";
          if (process.platform === "win32") proc.send({ type: "shutdown" });
          else proc.kill(signal);
          if (pauseStage && output.includes("[E2E] Stage entered:")) {
            await waitFor(`[Server] Received ${signal}`);
            // A backend that is shutting down can exit before it answers.
            await this.releaseStage().catch(async (error) => { if (await proc.exited !== 0) throw error; });
          }
        }
        await proc.exited;
        await drained;
        unfinished.delete(proc);
      })();
      return stopPromise;
    },
  };
}
