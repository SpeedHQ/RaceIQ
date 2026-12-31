import { spawn, type ChildProcess } from "node:child_process";
import { access, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { ISOLATED_ONLINE_ENV } from "@raceiq/e2e-support/config/isolated-online";
import { availablePorts } from "./available-ports";

interface IsolatedServerOptions {
  env?: Record<string, string>;
  sourceEntry?: string;
  /** `disabled` answers the password question before the first start, `new-install` leaves it open for the wizard, `older-release` leaves the database untouched. */
  dashboardAccess?: "disabled" | "new-install" | "older-release";
  /** Unset: setup is finished on this version. `true`: setup was finished before 1.0.0. `false`: setup never ran. */
  onboardingComplete?: boolean;
}

/** Subprocess controls stay in the runner; the production app gains no test endpoints. */
export class IsolatedServer {
  private backend: ChildProcess | null = null;
  private readonly logs: string[] = [];
  private backendLogStart = 0;
  private constructor(readonly root: string, readonly dataDir: string, readonly backendPort: number, readonly udpPort: number, private readonly options: IsolatedServerOptions) {}
  private get accessPending(): boolean { return (this.options.dashboardAccess ?? "disabled") !== "disabled"; }
  get baseURL(): string { return this.apiURL; }
  get apiURL(): string { return `http://127.0.0.1:${this.backendPort}`; }

  private env(): NodeJS.ProcessEnv {
    return { ...process.env, ...this.options.env, DATA_DIR: this.dataDir, SERVER_PORT: String(this.backendPort), UDP_PORT: String(this.udpPort), ...ISOLATED_ONLINE_ENV, PW_ACCESS_MODE: this.accessPending ? "pending" : "disabled", RACEIQ_SETUP_HOME: resolve(this.dataDir, "setup-home") };
  }
  private launch(args: string[], cwd = this.root, env = this.env(), command = "bun"): ChildProcess {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout?.on("data", (chunk: Buffer) => this.logs.push(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => this.logs.push(chunk.toString()));
    child.on("error", (error) => this.logs.push(String(error)));
    return child;
  }
  private async waitReady(url: string, child: ChildProcess): Promise<void> {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`Runtime exited before ready: ${this.logs.slice(-12).join("")}`);
      // HTTP answers before the UDP port is open; this line is logged after both.
      const listening = this.logs.slice(this.backendLogStart).join("").includes("RaceIQ Server is ready!");
      try { if (listening && (await fetch(url)).ok) return; } catch { /* Startup has not bound its listener yet. */ }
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
  static startFromSource(dataDir: string, { env, onboardingComplete }: Pick<IsolatedServerOptions, "env" | "onboardingComplete"> = {}): Promise<IsolatedServer> {
    return IsolatedServer.start(dataDir, { onboardingComplete, env: { RACEIQ_TEST_MODE: "0", DB_IN_MEMORY: "0", ...env }, sourceEntry: "apps/backend/src/bootstrap.ts" });
  }
  static async start(dataDir: string, options: IsolatedServerOptions = {}): Promise<IsolatedServer> {
    const root = fileURLToPath(new URL("../../../../", import.meta.url));
    const [backendPort, udpPort] = await availablePorts("tcp", "udp");
    const runtime = new IsolatedServer(root, dataDir, backendPort, udpPort, options);
    await mkdir(dataDir, { recursive: true });
    await writeFile(resolve(dataDir, "settings.json"), JSON.stringify({ ...(options.onboardingComplete === undefined ? { onboardingComplete: true, setupVersion: "1.0.0" } : { onboardingComplete: options.onboardingComplete }), udpPort: runtime.udpPort }));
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
    // The compiled build has production inlined; its Online worker accepts the loopback platform only under "test".
    const env = { ...this.env(), ...(this.options.sourceEntry ? { NODE_ENV: "production" } : {}), RACEIQ_APP_ROOT: this.root };
    this.backendLogStart = this.logs.length;
    this.backend = this.options.sourceEntry ? this.launch([this.options.sourceEntry], this.root, env) : await this.launchBinary(env);
    // The API refuses every call until the password question is answered; the page itself loads.
    await this.waitReady(`${this.apiURL}${this.accessPending ? "/" : "/api/status"}`, this.backend);
  }
  private async launchBinary(env: NodeJS.ProcessEnv): Promise<ChildProcess> {
    const binary = process.env.PW_COMPILED_BINARY ?? resolve(this.root, "dist", process.platform === "win32" ? "raceiq.exe" : "raceiq");
    await access(binary);
    return this.launch([], resolve(binary, ".."), env, binary);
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
  // fallow-ignore-next-line unused-class-member -- race-strategy integration tests call this on the started server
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
    await this.stopChild(this.backend);
    this.backend = null;
    await writeFile(resolve(this.dataDir, "runtime.log"), this.logs.join(""));
  }
}
