import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { e2eDir, engineDir, modelDir, speechDir } from "./paths";

export interface VoiceServer {
  port: number;
  url: string;
  pid: number;
  stop: () => Promise<void>;
}

let nextServer = 0;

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

export async function startVoiceServer(name: string, env: Record<string, string> = {}): Promise<VoiceServer> {
  const index = nextServer++;
  const port = 3190 + index;
  const url = `http://localhost:${port}`;
  mkdirSync(speechDir, { recursive: true });
  const log = createWriteStream(join(speechDir, `server-${name}.log`));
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
      PW_SKIP_STARTUP_SPLIT_MIGRATION: "1",
      PW_SEED_SCREENSHOTS: "1",
      PW_SEED_GAMES: "fm-2023",
      DATA_DIR: join(e2eDir, "test-results", `test-data-voice-${name}`),
      SERVER_PORT: String(port),
      UDP_PORT: String(5490 + index),
      RACEIQ_LIVE_ENGINEER_DIR: engineDir,
      RACEIQ_VOICE_CHAT_MODEL_DIR: modelDir,
      ...env,
    },
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  const stop = async () => {
    if (child.exitCode !== null || !child.pid) return;
    const { promise: exited, resolve } = Promise.withResolvers<void>();
    child.once("exit", () => resolve());
    killTree(child.pid);
    await exited;
  };
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Voice server ${name} exited ${child.exitCode}; see ${log.path}`);
    const ready = await fetch(`${url}/api/settings`).then((response) => response.ok, () => false);
    if (ready) return { port, url, pid: child.pid!, stop };
    await delay(250);
  }
  await stop();
  throw new Error(`Voice server ${name} did not become ready; see ${log.path}`);
}
