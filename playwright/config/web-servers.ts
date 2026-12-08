import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { E2ERuntime, ServerPorts } from "./runtime";
import { DEFAULT_GAMES } from "@raceiq/tooling-data/data/seed-db-options";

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

function serverLaunch(runtime: E2ERuntime, ports: ServerPorts, seeded: boolean, seedSetups = false): ServerLaunch {
  const script = runtime.devServer ? "support/server/start-dev-server.ts" : "support/server/start-server.ts";
  const env: Record<string, string> = {
    RACEIQ_E2E: "1",
    RACEIQ_DISABLE_TRAY: "1",
    DATA_DIR: ports.dataDir,
    SERVER_PORT: ports.port,
    UDP_PORT: ports.udpPort,
    NODE_ENV: runtime.devServer ? "test" : "production",
    PW_ACCESS_MODE: ports === runtime.freshInstall ? "pending" : "disabled",
    RACEIQ_SETUP_HOME: resolve(ports.dataDir, "setup-home"),
    RACEIQ_FEATURE_F1_EXPERIMENTS: "true",
  };
  if (runtime.devServer) {
    env.CLIENT_PORT = ports.clientPort;
    if (runtime.appRoot) env.RACEIQ_APP_ROOT = runtime.appRoot;
  }
  if (seeded) {
    if (runtime.screenshotOnly) env.COMMUNITY_TUNES_URL = pathToFileURL(resolve(__dirname, "../fixtures/community-tunes")).href;
    env.PW_SKIP_STARTUP_SPLIT_MIGRATION = "1";
    env.PW_SEED_SCREENSHOTS = "1";
    // Every seeded server, tunes included, restores the one shared snapshot (PW_SEEDED_DATABASE), so
    // games are fixed by it; narrowing would need a second snapshot. The snapshot carries its LMU
    // opponent indexes, so no server rebuilds one after boot.
    env.PW_SEED_GAMES = DEFAULT_GAMES.join(",");
    if (seedSetups) env.PW_SEED_SETUP_DATA = "1";
  }

  return { script, env, url: `http://localhost:${runtime.devServer ? ports.clientPort : ports.port}` };
}

export function createWebServers(runtime: E2ERuntime): WebServerDefinition[] {
  const launches: ServerLaunch[] = [];
  if (runtime.needsFreshServer) launches.push(serverLaunch(runtime, runtime.freshInstall, false));
  if (!runtime.screenshotOnly && runtime.needsTunesServer) {
    launches.push(serverLaunch(runtime, runtime.tunes, true, true));
  }
  if (!runtime.screenshotOnly && runtime.needsTunesUnseededServer) {
    launches.push(serverLaunch(runtime, runtime.tunesUnseeded, false));
  }
  if (runtime.needsSeededServer) launches.push(...runtime.seededLanes.map((lane) => serverLaunch(runtime, lane, true)));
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
