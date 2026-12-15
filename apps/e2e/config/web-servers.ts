import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { E2ERuntime, ServerPorts } from "@raceiq/e2e-support/config/runtime";
import { DEFAULT_GAMES } from "@raceiq/test-support/data/seed-db-options";

type ServerLaunch = {
  script: string;
  env: Record<string, string>;
  url: string;
};

type WebServerDefinition = {
  command: string;
  env: Record<string, string>;
  url: string;
  timeout: number;
  reuseExistingServer: false;
  stdout: "pipe";
  stderr: "pipe";
};

function devServerEnv(runtime: E2ERuntime, ports: ServerPorts): Record<string, string> {
  if (!runtime.devServer) return {};
  return { CLIENT_PORT: ports.clientPort, ...(runtime.appRoot ? { RACEIQ_APP_ROOT: runtime.appRoot } : {}) };
}

function seededEnv(runtime: E2ERuntime, seedSetups: boolean): Record<string, string> {
  return {
    ...(runtime.screenshotOnly ? { COMMUNITY_TUNES_URL: pathToFileURL(resolve(import.meta.dirname, "../fixtures/community-tunes")).href } : {}),
    PW_SKIP_STARTUP_SPLIT_MIGRATION: "1",
    PW_SEED_SCREENSHOTS: "1",
    PW_SEED_GAMES: DEFAULT_GAMES.join(","),
    ...(seedSetups ? { PW_SEED_SETUP_DATA: "1" } : {}),
  };
}

function baseServerEnv(runtime: E2ERuntime, ports: ServerPorts): Record<string, string> {
  return {
    RACEIQ_E2E: "1",
    RACEIQ_DISABLE_TRAY: "1",
    DATA_DIR: ports.dataDir,
    SERVER_PORT: ports.port,
    UDP_PORT: ports.udpPort,
    NODE_ENV: runtime.devServer ? "test" : "production",
    PW_ACCESS_MODE: ports === runtime.freshInstall ? "pending" : "disabled",
    RACEIQ_SETUP_HOME: resolve(ports.dataDir, "setup-home"),
    RACEIQ_FEATURE_F1_EXPERIMENTS: "true",
    RACEIQ_FEATURE_GAME_OVERLAYS: "true",
    RACEIQ_DISABLE_INSTALL_DISCOVERY: "1",
    // Marketing screenshots render real scenery only from an explicitly named install.
    ...(runtime.screenshotOnly ? {} : { F1_25_DIR: "", AC_EVO_KSPKG: "" }),
    ...devServerEnv(runtime, ports),
  };
}

function serverLaunch(runtime: E2ERuntime, ports: ServerPorts, seeded: boolean, seedSetups = false): ServerLaunch {
  const script = runtime.devServer ? "support/server/start-dev-server.ts" : "support/server/start-server.ts";
  const env = { ...baseServerEnv(runtime, ports), ...(seeded ? seededEnv(runtime, seedSetups) : {}) };
  return { script, env, url: `http://localhost:${runtime.devServer ? ports.clientPort : ports.port}` };
}

function tunesLaunches(runtime: E2ERuntime): ServerLaunch[] {
  if (runtime.screenshotOnly) return [];
  const launches: ServerLaunch[] = [];
  if (runtime.needsTunesServer) launches.push(serverLaunch(runtime, runtime.tunes, true, true));
  if (runtime.needsTunesUnseededServer) launches.push(serverLaunch(runtime, runtime.tunesUnseeded, false));
  return launches;
}

function collectLaunches(runtime: E2ERuntime): ServerLaunch[] {
  const launches: ServerLaunch[] = [];
  if (runtime.needsFreshServer) launches.push(serverLaunch(runtime, runtime.freshInstall, false));
  launches.push(...tunesLaunches(runtime));
  if (runtime.needsSeededServer) launches.push(...runtime.seededLanes.map((lane) => serverLaunch(runtime, lane, true)));
  return launches;
}

export function createWebServers(runtime: E2ERuntime): WebServerDefinition[] {
  const launches = collectLaunches(runtime);
  if (!launches.length) return [];
  // Playwright starts webServer entries one at a time; one launcher boots them all concurrently
  // and opens its readiness port once every server answers.
  const readyPort = process.env.PW_SERVERS_READY_PORT ?? "3139";
  return [{
    command: "bun support/server/start-servers.ts",
    env: { PW_SERVERS: JSON.stringify(launches), PW_SERVERS_READY_PORT: readyPort },
    url: `http://127.0.0.1:${readyPort}`,
    // Seeded CI servers can spend over two minutes migrating and importing fixtures
    // on slower runners before Playwright's HTTP readiness probe succeeds.
    timeout: 240_000,
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
  }];
}
