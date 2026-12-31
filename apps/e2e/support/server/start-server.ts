import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { resetTestDatabase } from "./reset-test-database";
import { seedE2ESetupData, seedScreenshotData } from "@raceiq/e2e-support/server/seed-screenshot-data";
import { startOnlineE2EPlatform } from "@raceiq/online/test-support/online-e2e-platform";

// Cross-platform launcher for Playwright projects that target the compiled
// raceiq binary.
//
// 1. Ensures the DATA_DIR exists and seeds settings.json so the server reads
//    deterministic test settings at startup:
//      - udpPort: non-default (avoids colliding with a running dev server) —
//        controlled by UDP_PORT env var so multiple projects can run
//        in parallel without fighting for the same socket.
//      - settings.json existence: skips the binary's first-run "open browser"
//        branch (spawn("open") currently kills the compiled macOS binary)
//      - onboardingComplete is left unset → schema default false → wizard shows
// 2. Spawns the compiled binary (raceiq / raceiq.exe) with its stdio wired
//    through so Playwright sees the server logs in its webServer output.
// 3. Forwards SIGTERM/SIGINT so Playwright can clean the server up between runs.

const repoDir = resolve(import.meta.dirname, "..", "..", "..", "..");
const dir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : resolve(repoDir, "apps", "e2e", "test-data");
const udpPort = Number(process.env.UDP_PORT ?? 15318);
const binaryName = process.platform === "win32" ? "raceiq.exe" : "raceiq";
const distDir = resolve(repoDir, "dist");
const binary = process.env.PW_COMPILED_BINARY ? resolve(process.env.PW_COMPILED_BINARY) : resolve(distDir, binaryName);
if (process.env.PW_COMPILED_BINARY && !isAbsolute(process.env.PW_COMPILED_BINARY)) {
  throw new Error("PW_COMPILED_BINARY must be an absolute path");
}

if (!existsSync(binary)) {
  throw new Error(`Compiled E2E server binary not found at "${binary}". Run "bun run build" first.`);
}
resetTestDatabase(dir);
mkdirSync(dir, { recursive: true });
writeFileSync(resolve(dir, "settings.json"), JSON.stringify({ udpPort, onboardingComplete: process.env.RACEIQ_E2E === "1", setupVersion: process.env.RACEIQ_E2E === "1" ? "1.0.0" : "" }));
if (process.env.PW_SEED_SETUP_DATA === "1") seedE2ESetupData(repoDir, dir);
seedScreenshotData(repoDir, dir);
// Initialize with the same revision as the binary under test: a newer checkout would migrate the database past what an older (base) binary can open.
const appRoot = process.env.RACEIQ_APP_ROOT ? resolve(process.env.RACEIQ_APP_ROOT) : repoDir;
// Revisions before the apps/e2e move keep the fixture under playwright/.
const accessScript = ["apps/e2e", "playwright"].map((dir) => resolve(appRoot, dir, "support/server/initialize-access.ts")).find((path) => existsSync(path));
if (!accessScript) throw new Error(`No initialize-access.ts under ${appRoot}`);
const access = spawnSync("bun", [accessScript], { cwd: appRoot, env: { ...process.env, DATA_DIR: dir }, stdio: "inherit" });
if (access.status !== 0) throw new Error("Failed to initialize dashboard access fixture");

const onlinePlatform = process.env.RACEIQ_E2E === "1" ? await startOnlineE2EPlatform() : null;
const launchEnv = { ...process.env, ...onlinePlatform?.env, NODE_ENV: process.env.RACEIQ_E2E === "1" ? "test" : process.env.NODE_ENV, RACEIQ_APP_ROOT: repoDir };

// cwd = dist/ so the binary resolves its native libsql addon from
// dist/node_modules/@libsql/<target> — native .node modules can't be embedded
// in a Bun single-file executable (oven-sh/bun#18909). This matches the
// installed layout, where raceiq.exe sits next to node_modules/.
const child = spawn(binary, {
  stdio: "inherit",
  cwd: process.env.PW_COMPILED_BINARY ? resolve(binary, "..") : distDir,
  // Compiled Bun binaries exit at startup when the caller's BUN_OPTIONS contains --preload.
  env: { ...process.env, ...launchEnv, BUN_OPTIONS: undefined, RACEIQ_APP_ROOT: process.env.RACEIQ_APP_ROOT ?? repoDir },
});

child.on("error", (error) => {
  console.error(`[E2E] Failed to start compiled server: ${error.message}`);
  void onlinePlatform?.close().finally(() => process.exit(1));
});

child.on("exit", (code, signal) => {
  void onlinePlatform?.close().finally(() => {
    if (!shuttingDown) console.error(`[E2E] Compiled server exited unexpectedly: code=${code}, signal=${signal}`);
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
});

let shuttingDown = false;
const forward = (sig: NodeJS.Signals) => {
  if (shuttingDown) return;
  shuttingDown = true;
  child.kill(sig);
};
process.on("SIGTERM", () => forward("SIGTERM"));
process.on("SIGINT", () => forward("SIGINT"));
