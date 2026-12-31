import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { resetTestDatabase } from "./reset-test-database";
import { seedE2ESetupData, seedScreenshotData } from "@raceiq/e2e-support/server/seed-screenshot-data";
import { startOnlineE2EPlatform } from "@raceiq/online/test-support/online-e2e-platform";

const repoDir = process.env.RACEIQ_APP_ROOT ? resolve(process.env.RACEIQ_APP_ROOT) : resolve(import.meta.dirname, "..", "..", "..", "..");
const dir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(repoDir, "apps", "e2e", "test-data");
const serverPort = process.env.SERVER_PORT ?? "3118";
const clientPort = process.env.CLIENT_PORT ?? "4118";
const udpPort = process.env.UDP_PORT ?? "15318";
resetTestDatabase(dir);

mkdirSync(dir, { recursive: true });
writeFileSync(resolve(dir, "settings.json"), JSON.stringify({ udpPort: Number(udpPort), onboardingComplete: process.env.RACEIQ_E2E === "1", setupVersion: process.env.RACEIQ_E2E === "1" ? "1.0.0" : "" }));
seedScreenshotData(repoDir, dir);
const access = spawnSync("bun", [resolve(repoDir, "apps/e2e/support/server/initialize-access.ts")], { cwd: repoDir, env: { ...process.env, DATA_DIR: dir }, stdio: "inherit" });
if (access.status !== 0) throw new Error("Failed to initialize dashboard access fixture");
if (process.env.PW_SEED_SETUP_DATA === "1") seedE2ESetupData(repoDir, dir);


const paraglide = spawnSync("bun", ["packages/tooling/dev/paraglide-dev.ts", "--once"], {
  cwd: repoDir,
  stdio: "inherit",
  env: process.env,
});
if (paraglide.status !== 0) process.exit(paraglide.status ?? 1);
const onlinePlatform = process.env.RACEIQ_E2E === "1" ? await startOnlineE2EPlatform() : null;
const serverEnv = { ...process.env, ...onlinePlatform?.env };

// Installed-asset scenarios need the same loopback-only proxy proof as local development.
const localProxy = process.env.F1_25_DIR ? { DEV_LOCAL_AI_PROXY_TOKEN: randomBytes(32).toString("hex") } : {};
const server = spawn("bun", ["run", "apps/backend/src/index.ts"], {
  cwd: repoDir,
  stdio: "inherit",
  env: { ...process.env, ...localProxy, ...serverEnv, DATA_DIR: dir, SERVER_PORT: serverPort, UDP_PORT: udpPort },
});
const client = spawn("bun", ["run", "dev", "--", "--host", "127.0.0.1", "--port", clientPort], {
  cwd: resolve(repoDir, "apps", "client"),
  stdio: "inherit",
  env: {
    ...serverEnv,
    SERVER_PORT: serverPort,
    ...localProxy,
    PROXY_TARGET: process.env.F1_25_DIR ? undefined : `http://127.0.0.1:${serverPort}`,
  },
});

const children: ChildProcess[] = [server, client];
let shuttingDown = false;

function stop(signal: NodeJS.Signals, exitCode?: number) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) child.kill(signal);
  void onlinePlatform?.close().catch((error) => console.error(`[E2E] Failed to stop Online provider fixture: ${String(error)}`));
  if (exitCode !== undefined) process.exitCode = exitCode;
}

for (const child of children) {
  child.on("exit", (code, signal) => {
    if (!shuttingDown) stop("SIGTERM", signal ? 1 : (code ?? 1));
  });
}

process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
