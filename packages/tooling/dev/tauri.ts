import { randomBytes } from "node:crypto";
import { rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseOnboardingOverride } from "@raceiq/backend-core/runtime/options";
import { KNOWN_GAME_IDS } from "@raceiq/shared/games/ids";
import { availableHttpPort } from "./available-port";
import { dashboardName } from "./dashboard-name";
import { localOnlineEnvironment } from "./local-online";
import { isSourceChange } from "./source-change";

function parseDumpGame(args: readonly string[]): string | null {
  const inline = args.find((arg) => arg.startsWith("--dump="));
  const index = args.indexOf("--dump");
  const game = inline ? inline.slice("--dump=".length) : index === -1 ? null : args[index + 1] ?? "";
  if (game === null) return null;
  if (!(KNOWN_GAME_IDS as readonly string[]).includes(game)) {
    throw new Error(`--dump must be followed by one of: ${KNOWN_GAME_IDS.join(", ")}`);
  }
  return game;
}

const onboarding = parseOnboardingOverride(process.argv.slice(2));
const dumpGame = parseDumpGame(process.argv.slice(2));
const serverPort = process.env.SERVER_PORT ?? String(await availableHttpPort());
const vitePort = String(await availableHttpPort());
const viteUrl = `http://127.0.0.1:${vitePort}/`;
const dataDirectory = resolve(process.env.RACEIQ_DESKTOP_DATA_DIR || process.env.DATA_DIR || "data");
const environment = {
  ...process.env,
  ...await localOnlineEnvironment(),
  RACEIQ_DESKTOP_DATA_DIR: dataDirectory,
  SERVER_PORT: serverPort,
  RACEIQ_DEV_SERVER_HOST: "127.0.0.1",
  RACEIQ_DESKTOP_DEV_URL: viteUrl,
  DEV_LOCAL_AI_PROXY_TOKEN: randomBytes(32).toString("hex"),
  ...(onboarding === null ? {} : { RACEIQ_DESKTOP_DEV_ONBOARDING: String(onboarding) }),
  ...(dumpGame === null ? {} : { RACEIQ_DESKTOP_DUMP_GAME: dumpGame }),
};

const children: Bun.Subprocess[] = [];
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));
process.on("exit", () => {
  for (const child of children) child.kill();
});

function spawn(command: string[], cwd = process.cwd(), env: Record<string, string | undefined> = environment): Bun.Subprocess {
  const child = Bun.spawn(command, { cwd, env, stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  children.push(child);
  return child;
}

const prepareExitCode = await spawn(["bun", "packages/tooling/dev/paraglide-dev.ts", "--once", "--js-only"]).exited;
if (prepareExitCode !== 0) process.exit(prepareExitCode);
spawn(["bun", "packages/tooling/dev/paraglide-dev.ts"]);
// React's development build starves the overlay of frames while a game is running.
const vite = spawn(
  ["bun", "run", "dev", "--host", "127.0.0.1", "--port", vitePort, "--strictPort"],
  join(process.cwd(), "apps", "client"),
  { ...environment, NODE_ENV: "production" },
);

const deadline = Date.now() + 60_000;
while (!(await fetch(viteUrl).then((response) => response.ok, () => false))) {
  if (vite.exitCode !== null) process.exit(vite.exitCode);
  if (Date.now() > deadline) throw new Error(`Vite did not become ready at ${viteUrl}`);
  await Bun.sleep(200);
}
console.log(`[Dev] Desktop dashboard: ${viteUrl}; backend HTTP: ${serverPort}; data: ${dataDirectory}`);

// `tauri dev` kills the host to rebuild, leaving a ghost tray icon per restart on Windows.
// Watch the native sources here instead and ask the host to quit gracefully first.
const quitFile = join(tmpdir(), `raceiq-desktop-dev-quit-${process.pid}`);
const nativeEnvironment = { ...environment, RACEIQ_DESKTOP_DEV_QUIT_FILE: quitFile };
process.on("exit", () => rmSync(quitFile, { force: true }));

let restartRequested = false;
let wakeIdle: (() => void) | null = null;
let changeTimer: Timer | undefined;
let hostStartedAt = Date.now();
const nativeSources = join(process.cwd(), "apps", "desktop", "src-tauri");
watch(nativeSources, { recursive: true }, (event, file) => {
  if (!file || /^(target|gen)([\\/]|$)/.test(file) || !isSourceChange(event, join(nativeSources, file), hostStartedAt)) return;
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => {
    restartRequested = true;
    if (wakeIdle) wakeIdle();
    else writeFileSync(quitFile, "");
  }, 300);
});

const devConfig = JSON.stringify({
  // The app allows one instance per identifier, and the installed app or another worktree may be running.
  identifier: `com.speedhq.${dashboardName()}.dev`,
  // Dev runs the backend from source, so the compiled backend resource may not exist yet.
  bundle: { resources: [] },
});
while (true) {
  rmSync(quitFile, { force: true });
  restartRequested = false;
  hostStartedAt = Date.now();
  const exitCode = await spawn(
    ["bun", "run", "--cwd", "apps/desktop", "native:dev", "--no-watch", "--config", devConfig],
    process.cwd(),
    nativeEnvironment,
  ).exited;
  if (restartRequested) continue;
  if (exitCode === 0) process.exit(0);
  console.log(`[Dev] Desktop host exited with code ${exitCode}; waiting for native source changes`);
  const idle = Promise.withResolvers<void>();
  wakeIdle = idle.resolve;
  await idle.promise;
  wakeIdle = null;
}
