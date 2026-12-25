import { spawn, type ChildProcess } from "node:child_process";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { access, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

async function availablePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((accept, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", accept); });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected allocated TCP port");
  await new Promise<void>((accept, reject) => server.close((error) => error ? reject(error) : accept()));
  return address.port;
}

async function availableUdpPort(): Promise<number> {
  const socket = createSocket("udp4");
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  return port;
}

export interface IsolatedServerOptions {
  binaryPath?: string;
  env?: Record<string, string>;
  sourceEntry?: string;
  /** `disabled` answers the password question before the first start, `new-install` leaves it open for the wizard, `older-release` leaves the database untouched. */
  dashboardAccess?: "disabled" | "new-install" | "older-release";
  onboardingComplete?: boolean;
}

/** Subprocess controls stay in the runner; the production app gains no test endpoints. */
export class IsolatedServer {
  private backend: ChildProcess | null = null;
  private readonly logs: string[] = [];
  private backendLogStart = 0;
  private inputSequence = 0;
  private inflightInputs = 0;
  private keepAlive: NodeJS.Timeout | null = null;
  private heldInput: { scoringLagSeconds?: number; inPits?: boolean } = {};
  private constructor(readonly root: string, readonly dataDir: string, readonly backendPort: number, readonly udpPort: number, private readonly options: IsolatedServerOptions) {}
  private get accessPending(): boolean { return (this.options.dashboardAccess ?? "disabled") !== "disabled"; }
  get baseURL(): string { return this.apiURL; }
  get apiURL(): string { return `http://127.0.0.1:${this.backendPort}`; }

  private env(): NodeJS.ProcessEnv {
    return { ...process.env, ...this.options.env, DATA_DIR: this.dataDir, SERVER_PORT: String(this.backendPort), UDP_PORT: String(this.udpPort), NODE_ENV: "test", RACEIQ_E2E: "1", PW_ACCESS_MODE: this.accessPending ? "pending" : "disabled", RACEIQ_SETUP_HOME: resolve(this.dataDir, "setup-home") };
  }
  private launch(args: string[], cwd = this.root, env = this.env(), command = "bun", input = false): ChildProcess {
    const child = spawn(command, args, { cwd, env, stdio: [input ? "pipe" : "ignore", "pipe", "pipe"] });
    child.stdout?.on("data", (chunk: Buffer) => this.logs.push(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => this.logs.push(chunk.toString()));
    child.on("error", (error) => this.logs.push(String(error)));
    return child;
  }
  private async waitReady(url: string, child: ChildProcess): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Runtime exited before ready: ${this.logs.slice(-12).join("")}`);
      try { if ((await fetch(url)).ok) return; } catch { /* Startup has not bound its listener yet. */ }
      await delay(200);
    }
    throw new Error(`Runtime readiness timed out: ${url}\n${this.logs.slice(-12).join("")}`);
  }
  private async stopChild(child: ChildProcess | null): Promise<void> {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise<void>((accept) => child.once("exit", () => accept()));
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
    try {
      await exited;
      if (child.signalCode === "SIGKILL") throw new Error(`Runtime failed to drain before shutdown: ${this.logs.slice(-12).join("")}`);
    } finally { clearTimeout(timer); }
  }
  /** Runs the backend from source, so integration tests need no compiled build. The Bun test preload sets test mode, which would select another database file. */
  static startFromSource(dataDir: string): Promise<IsolatedServer> {
    return IsolatedServer.start(dataDir, { env: { RACEIQ_TEST_MODE: "0", DB_IN_MEMORY: "0" }, sourceEntry: "apps/backend/src/bootstrap.ts" });
  }
  static async start(dataDir: string, options: IsolatedServerOptions = {}): Promise<IsolatedServer> {
    const root = fileURLToPath(new URL("../../../../", import.meta.url));
    const runtime = new IsolatedServer(root, dataDir, await availablePort(), await availableUdpPort(), options);
    await mkdir(dataDir, { recursive: true });
    await writeFile(resolve(dataDir, "settings.json"), JSON.stringify({ onboardingComplete: options.onboardingComplete ?? true, udpPort: runtime.udpPort }));
    if (options.dashboardAccess !== "older-release") await runtime.initializeAccess();
    try {
      await runtime.startBackend();
      return runtime;
    } catch (error) { await runtime.stop(); throw error; }
  }
  private async initializeAccess(): Promise<void> {
    const initialize = this.launch(["apps/e2e/support/server/initialize-access.ts"]);
    const code = await new Promise<number | null>((accept) => initialize.once("exit", accept));
    if (code !== 0) throw new Error(`Access initialization failed: ${this.logs.join("")}`);
  }
  private async startBackend(): Promise<void> {
    const env = { ...this.env(), NODE_ENV: "production", RACEIQ_APP_ROOT: this.root };
    this.backendLogStart = this.logs.length;
    this.backend = this.options.sourceEntry ? this.launch([this.options.sourceEntry], this.root, env) : await this.launchBinary(env);
    // The API refuses every call until the password question is answered; the page itself loads.
    await this.waitReady(`${this.apiURL}${this.accessPending ? "/" : "/api/status"}`, this.backend);
  }
  private async launchBinary(env: NodeJS.ProcessEnv): Promise<ChildProcess> {
    const binary = this.options.binaryPath ?? process.env.PW_COMPILED_BINARY ?? resolve(this.root, "dist", process.platform === "win32" ? "raceiq.exe" : "raceiq");
    await access(binary);
    return this.launch([], resolve(binary, ".."), env, binary, this.options.binaryPath != null);
  }
  /** Drive a runner-owned native-source fixture over stdin, not a production HTTP endpoint. A native source polls continuously in production, and the backend expires frames after 5s of silence, so idle gaps are filled with no-op polls. */
  async nativeInput(input: unknown): Promise<void> {
    const { scoringLagSeconds, inPits } = input as { scoringLagSeconds?: number; inPits?: boolean };
    this.heldInput = { scoringLagSeconds, inPits };
    this.keepAlive ??= setInterval(() => {
      if (this.inflightInputs === 0) void this.deliverNativeInput({ laps: 0, ...this.heldInput }).catch(() => undefined);
    }, 2_000);
    this.inflightInputs++;
    try { await this.deliverNativeInput(input); } finally { this.inflightInputs--; }
  }
  private async deliverNativeInput(input: unknown): Promise<void> {
    const backend = this.backend;
    if (!backend?.stdin || !backend.stdout) throw new Error("Native fixture runtime is not running");
    const sequence = ++this.inputSequence;
    await new Promise<void>((accept, reject) => {
      let output = "";
      const cleanup = () => { clearTimeout(timer); backend.stdout!.off("data", received); backend.off("exit", exited); };
      const received = (chunk: Buffer) => {
        output = (output + chunk.toString()).slice(-4096);
        if (output.includes(`LMU_TEST_ACK:${sequence}\n`)) { cleanup(); accept(); }
      };
      const exited = () => { cleanup(); reject(new Error(`Native fixture exited: ${this.logs.slice(-12).join("")}`)); };
      const timer = setTimeout(() => { cleanup(); reject(new Error(`Native fixture command ${sequence} timed out: ${this.logs.slice(-12).join("")}`)); }, 60_000);
      backend.stdout!.on("data", received);
      backend.once("exit", exited);
      backend.stdin!.write(`${JSON.stringify({ sequence, input })}\n`);
    });
  }
  async waitForStrategyBackfill(): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (this.logs.slice(this.backendLogStart).join("").includes("[StrategyBackfill] Complete:")) return;
      if (!this.backend || this.backend.exitCode !== null || this.backend.signalCode !== null) break;
      await delay(100);
    }
    throw new Error(`Strategy backfill did not settle: ${this.logs.slice(-12).join("")}`);
  }
  async restart(): Promise<void> { await this.stopChild(this.backend); this.backend = null; await this.startBackend(); }
  async crash(): Promise<void> {
    const backend = this.backend;
    if (!backend || backend.exitCode !== null || backend.signalCode !== null) throw new Error("Expected a running backend to crash");
    await new Promise<void>((accept) => { backend.once("exit", () => accept()); backend.kill("SIGKILL"); });
    this.backend = null;
  }
  /** Fault injection touches only this runner-owned disposable database. */
  async setPersistenceFailure(enabled: boolean, table: "strategy_lap_metrics" | "strategy_source_admissions" | "laps" = "strategy_lap_metrics"): Promise<void> {
    const sql = enabled
      ? `CREATE TRIGGER strategy_e2e_fail BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'strategy E2E injected storage failure'); END`
      : "DROP TRIGGER IF EXISTS strategy_e2e_fail";
    const child = this.launch(["-e", 'import { Database } from "bun:sqlite"; const db = new Database(process.argv[1]); db.run("PRAGMA busy_timeout=5000"); db.run(process.argv[2]); db.close();', resolve(this.dataDir, "app.db"), sql]);
    const code = await new Promise<number | null>((accept) => child.once("exit", accept));
    if (code !== 0) throw new Error(`Failed to configure persistence fault: ${this.logs.slice(-12).join("")}`);
  }
  /** Read or mutate only this runner's disposable SQLite fixture, never application data. */
  async databaseStatement(sql: string, args: Array<string | number | null> = [], write = false): Promise<unknown> {
    const child = this.launch(["-e",
      'import { Database } from "bun:sqlite"; const db = new Database(process.argv[1]); db.run("PRAGMA foreign_keys=ON"); db.run("PRAGMA busy_timeout=5000"); const args = JSON.parse(process.argv[3]); const rows = process.argv[4] === "write" ? (db.run(process.argv[2], args), []) : db.query(process.argv[2]).all(...args); console.log(JSON.stringify(rows)); db.close();',
      resolve(this.dataDir, "app.db"), sql, JSON.stringify(args), write ? "write" : "read"]);
    let stdout = "";
    child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    const code = await new Promise<number | null>((accept, reject) => { child.once("error", reject); child.once("close", accept); });
    if (code !== 0) throw new Error(`Fixture database statement failed: ${this.logs.slice(-12).join("")}`);
    return JSON.parse(stdout);
  }
  async stop(): Promise<void> {
    clearInterval(this.keepAlive ?? undefined);
    this.keepAlive = null;
    await this.stopChild(this.backend);
    this.backend = null;
    await writeFile(resolve(this.dataDir, "runtime.log"), this.logs.join(""));
  }
}
