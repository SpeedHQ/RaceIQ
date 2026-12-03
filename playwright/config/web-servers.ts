import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { E2ERuntime, ServerPorts } from "./runtime";
import { DEFAULT_GAMES } from "@raceiq/tooling-data/data/seed-db-options";

type WebServerDefinition = {
  command: string;
  env: Record<string, string>;
  url: string;
  timeout: number;
  reuseExistingServer: false;
  stdout: "pipe";
  stderr: "pipe";
};

function serverDefinition(runtime: E2ERuntime, ports: ServerPorts, seeded: boolean, seedSetups = false): WebServerDefinition {
  const command = runtime.devServer ? "bun support/server/start-dev-server.ts" : "bun support/server/start-server.ts";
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
    env.RACEIQ_FEATURE_IRACING_ADAPTER = "true";
    env.PW_SEED_GAMES = DEFAULT_GAMES.join(",");
    if (seedSetups) env.PW_SEED_SETUP_DATA = "1";
  }

  return {
    command,
    env,
    url: `http://localhost:${runtime.devServer ? ports.clientPort : ports.port}`,
    // Seeded CI servers can spend over two minutes migrating and importing fixtures
    // on slower runners before Playwright's HTTP readiness probe succeeds.
    timeout: 240_000,
    reuseExistingServer: false,
    stdout: "pipe",
    stderr: "pipe",
  };
}
export function createWebServers(runtime: E2ERuntime): WebServerDefinition[] {
  if (runtime.uiScreenshots) {
    return [{
      command: "bun --cwd ../client dev --host 0.0.0.0 --port 5173",
      env: { NODE_ENV: "test" },
      url: "http://localhost:5173",
      timeout: 120_000,
      reuseExistingServer: false,
      stdout: "pipe",
      stderr: "pipe",
    }];
  }

  const servers: WebServerDefinition[] = [];
  if (runtime.needsFreshServer) servers.push(serverDefinition(runtime, runtime.freshInstall, false));
  if (!runtime.screenshotOnly && runtime.needsTunesServer) {
    servers.push(serverDefinition(runtime, runtime.tunes, true, true));
  }
  if (!runtime.screenshotOnly && runtime.needsTunesUnseededServer) {
    servers.push(serverDefinition(runtime, runtime.tunesUnseeded, false));
  }
  if (runtime.needsSeededServer) servers.push(serverDefinition(runtime, runtime.seeded, true));
  return servers;
}
