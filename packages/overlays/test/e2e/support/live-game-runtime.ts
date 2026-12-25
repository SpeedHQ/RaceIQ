import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const run = promisify(execFile);

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((accept, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", accept); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected allocated TCP port");
  await new Promise<void>((accept, reject) => server.close((error) => error ? reject(error) : accept()));
  return address.port;
}

export const liveGameBinary = resolve(ROOT, "dist", `overlay-live-game-${process.pid}${process.platform === "win32" ? ".exe" : ""}`);

export async function buildLiveGameBackend(): Promise<void> {
  await run("bun", ["build", "--compile", "--root", ".", "--external", "@duckdb/node-bindings-*",
    "--define", 'process.env.NODE_ENV="production"', "--define", 'process.env.RACEIQ_FEATURE_IRACING_ADAPTER="true"',
    "apps/backend/test/support/running-game-entry.ts",
    "apps/backend/src/runtime/startup-worker-entry.ts", "apps/backend/src/live-worker/entry.ts", "apps/backend/src/radio-worker/entry.ts",
    "packages/capture-splitting/src/worker.ts", "packages/capture-formats/src/session/source-writer-worker.ts", "packages/lap-replay/server/scene-worker.ts",
    "apps/backend/src/worker-pool/entry.ts", "apps/backend/src/session-capture/live-worker-entry.ts",
    "packages/backend-core/session-capture/lmu-opponent-index-worker.ts", "--outfile", liveGameBinary], { cwd: ROOT });
}

/** The real backend and client on their own data directory; only the scan for a running game is driven by the test. */
export class LiveGameRuntime {
  private readonly logs: string[] = [];
  private constructor(private readonly backend: ChildProcess, readonly baseURL: string) {
    const log = (chunk: Buffer) => this.logs.push(chunk.toString());
    backend.stdout?.on("data", log);
    backend.stderr?.on("data", log);
    backend.on("error", (error) => this.logs.push(String(error)));
  }

  static async start(dataDir: string, overlaySettings: Record<string, unknown>): Promise<LiveGameRuntime> {
    const [port, udpPort] = [await availablePort(), await availablePort()];
    const env: NodeJS.ProcessEnv = {
      ...process.env, DATA_DIR: dataDir, SERVER_PORT: String(port), UDP_PORT: String(udpPort), RACEIQ_E2E: "1",
      PW_ACCESS_MODE: "disabled", RACEIQ_SETUP_HOME: resolve(dataDir, "setup-home"),
    };
    await mkdir(dataDir, { recursive: true });
    await writeFile(resolve(dataDir, "settings.json"), JSON.stringify({ onboardingComplete: true, udpPort, ...overlaySettings }));
    await run("bun", ["apps/e2e/support/server/initialize-access.ts"], { cwd: ROOT, env: { ...env, NODE_ENV: "test" } });
    const backend = spawn(liveGameBinary, [], { cwd: resolve(ROOT, "dist"), env: { ...env, NODE_ENV: "production", RACEIQ_APP_ROOT: ROOT }, stdio: "pipe" });
    const runtime = new LiveGameRuntime(backend, `http://127.0.0.1:${port}`);
    try {
      await runtime.waitReady();
      return runtime;
    } catch (error) {
      await runtime.stop();
      throw error;
    }
  }

  private failure(message: string): Error {
    return new Error(`${message}: ${this.logs.slice(-12).join("")}`);
  }

  private exited(): boolean {
    return this.backend.exitCode !== null || this.backend.signalCode !== null;
  }

  private async waitReady(): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (this.exited()) throw this.failure("Backend exited before ready");
      const ready = await fetch(`${this.baseURL}/api/status`).then((response) => response.ok, () => false);
      if (ready) return;
      await delay(200);
    }
    throw this.failure("Backend readiness timed out");
  }

  /** Reports `gameId` as the running game, or none. */
  async setRunningGame(gameId: string | null): Promise<void> {
    const from = this.logs.length;
    this.backend.stdin!.write(`${gameId ?? ""}\n`);
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      if (/RUNNING_GAME_ACK:(.*)\r?\n/.exec(this.logs.slice(from).join(""))?.[1]?.trim() === (gameId ?? "")) return;
      if (this.exited()) throw this.failure("Backend exited");
      await delay(50);
    }
    throw this.failure("Running game was not acknowledged");
  }

  async stop(): Promise<void> {
    if (this.exited() || this.backend.pid === undefined) return;
    const exited = new Promise<void>((accept) => this.backend.once("exit", () => accept()));
    this.backend.kill("SIGTERM");
    const timer = setTimeout(() => this.backend.kill("SIGKILL"), 30_000);
    try { await exited; } finally { clearTimeout(timer); }
  }
}
