import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const e2eDir = resolve(import.meta.dirname, "../..");

export interface IsolatedServer {
  port: number;
  udpPort: number;
  url: string;
  pid: number;
  logPath: string;
  stop: () => Promise<void>;
}

export interface IsolatedServerOptions {
  name: string;
  port: number;
  udpPort: number;
  dataDir: string;
  logPath: string;
  env?: Record<string, string>;
}

function killTree(pid: number): void {
  if (process.platform === "win32") spawnSync("taskkill", ["/T", "/F", "/PID", String(pid)]);
  else {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      return;
    }
  }
}

/** Starts the compiled app with its own ports and data directory. */
export async function startIsolatedServer({ name, port, udpPort, dataDir, logPath, env = {} }: IsolatedServerOptions): Promise<IsolatedServer> {
  const url = `http://localhost:${port}`;
  mkdirSync(dirname(logPath), { recursive: true });
  const log = createWriteStream(logPath);
  // An agent or editor shell may preload scripts into Bun and Node; the compiled server refuses them.
  const inherited = { ...process.env };
  delete inherited.BUN_OPTIONS;
  delete inherited.NODE_OPTIONS;
  const child: ChildProcess = spawn("bun", ["support/server/start-server.ts"], {
    cwd: e2eDir,
    detached: process.platform !== "win32",
    env: {
      ...inherited,
      NODE_ENV: "production",
      RACEIQ_E2E: "1",
      RACEIQ_DISABLE_TRAY: "1",
      RACEIQ_DISABLE_INSTALL_DISCOVERY: "1",
      PW_ACCESS_MODE: "disabled",
      DATA_DIR: dataDir,
      SERVER_PORT: String(port),
      UDP_PORT: String(udpPort),
      ...env,
    },
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  const stop = async () => {
    if (child.exitCode !== null || !child.pid) return;
    const { promise: exited, resolve: onExit } = Promise.withResolvers<void>();
    child.once("exit", () => onExit());
    killTree(child.pid);
    await exited;
  };
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Server ${name} exited ${child.exitCode}; see ${logPath}`);
    const ready = await fetch(`${url}/api/settings`).then((response) => response.ok, () => false);
    if (ready) return { port, udpPort, url, pid: child.pid!, logPath, stop };
    await delay(250);
  }
  await stop();
  throw new Error(`Server ${name} did not become ready; see ${logPath}`);
}
