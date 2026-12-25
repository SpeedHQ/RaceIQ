import { availableParallelism } from "node:os";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type E2EServerMode = "dev" | "compiled";
export type E2EServerSet = "all" | "fresh" | "tunes" | "tunes-unseeded" | "seeded" | "isolated" | "smoke";

export interface E2ERuntime {
  serverMode: E2EServerMode;
  serverSet: E2EServerSet;
  devServer: boolean;
  screenshotOnly: boolean;
  seededScreenshots: boolean;
  parallelScreenshotRun: boolean;
  screenshotWorkers: number;
  testWorkers: number;
  appRoot?: string;
  needsFreshServer: boolean;
  needsTunesServer: boolean;
  needsTunesUnseededServer: boolean;
  needsSeededServer: boolean;
  freshInstall: ServerPorts;
  tunes: ServerPorts;
  tunesUnseeded: ServerPorts;
  seeded: ServerPorts;
  /** One seeded server per worker slot; `seeded` is the current worker's lane. */
  seededLanes: ServerPorts[];
}

export interface ServerPorts {
  port: string;
  clientPort: string;
  udpPort: string;
  dataDir: string;
}

function readServerMode(): E2EServerMode {
  const value = process.env.E2E_SERVER_MODE ?? "compiled";
  if (value !== "dev" && value !== "compiled") {
    throw new Error(`Unsupported E2E_SERVER_MODE "${value}" (expected dev or compiled)`);
  }
  return value;
}

function readServerSet(): E2EServerSet {
  const value = process.env.PW_SERVER_SET ?? "all";
  if (value !== "all" && value !== "fresh" && value !== "tunes" && value !== "tunes-unseeded" && value !== "seeded" && value !== "isolated" && value !== "smoke") {
    throw new Error(`Unsupported PW_SERVER_SET "${value}" (expected all, fresh, tunes, tunes-unseeded, seeded, isolated, or smoke)`);
  }
  return value;
}

function readPositiveWorkers(): number {
  const fallback = process.env.CI ? 2 : 4;
  const requested = Number.parseInt(process.env.PW_SCREENSHOT_WORKERS ?? String(fallback), 10);
  return Number.isFinite(requested) && requested > 0 ? requested : fallback;
}

function dataDir(value: string | undefined, fallback: string): string {
  return resolve(value ?? fallback);
}

// Test data and results live in the playwright workspace (as before this module moved out of it), never inside this package.
function playwrightWorkspaceDir(): string {
  for (let dir = import.meta.dirname; ; dir = dirname(dir)) {
    const manifest = resolve(dir, "package.json");
    if (existsSync(manifest) && "workspaces" in JSON.parse(readFileSync(manifest, "utf8"))) return resolve(dir, "apps", "e2e");
    if (dirname(dir) === dir) throw new Error(`No workspace root above ${import.meta.dirname}`);
  }
}

const playwrightDir = playwrightWorkspaceDir();
const serverMode = readServerMode();
const serverSet = readServerSet();
const screenshotOnly = process.env.PW_SCREENSHOT_ONLY === "1";
const seededScreenshots = process.env.PW_SEED_SCREENSHOTS === "1";

// Every worker slot owns its own seeded server (see `seededLanes`), so specs never share mutable
// server state and workers scale with the machine. CI sets PW_WORKERS per job (see playwright.yml);
// the fallback only applies when PW_WORKERS is unset or invalid.
const defaultTestWorkers = Math.max(2, Math.floor(availableParallelism() / 4));
const requestedTestWorkers = Number.parseInt(process.env.PW_WORKERS ?? String(defaultTestWorkers), 10);
const testWorkers = Number.isFinite(requestedTestWorkers) && requestedTestWorkers > 0 ? requestedTestWorkers : defaultTestWorkers;

// Lane 0 keeps the configurable seeded ports; extra lanes restore the same snapshot on their own
// ports and DATA_DIR. Dev mode and screenshot runs keep one server.
const seededLaneCount = serverMode === "compiled" && !screenshotOnly ? testWorkers : 1;
const seededLanes: ServerPorts[] = Array.from({ length: seededLaneCount }, (_, lane) => lane === 0
  ? {
    port: process.env.PW_SEEDED_E2E_PORT ?? "3120",
    clientPort: process.env.PW_SEEDED_E2E_CLIENT_PORT ?? "4120",
    udpPort: process.env.PW_SEEDED_E2E_UDP_PORT ?? "15320",
    dataDir: dataDir(process.env.PW_SEEDED_E2E_DATA_DIR, resolve(playwrightDir, "test-results", "test-data-seeded")),
  }
  : {
    port: String(3140 + lane),
    clientPort: String(4140 + lane),
    udpPort: String(15340 + lane),
    dataDir: resolve(playwrightDir, "test-results", `test-data-seeded-${lane}`),
  });
// Playwright re-evaluates the config inside each worker, where TEST_PARALLEL_INDEX selects its lane.
const lane = Number.parseInt(process.env.TEST_PARALLEL_INDEX ?? "0", 10) % seededLanes.length;

export const runtime: E2ERuntime = {
  serverMode,
  serverSet,
  devServer: serverMode === "dev",
  screenshotOnly,
  seededScreenshots,
  parallelScreenshotRun: screenshotOnly && seededScreenshots,
  screenshotWorkers: readPositiveWorkers(),
  testWorkers,
  ...(process.env.RACEIQ_APP_ROOT ? { appRoot: process.env.RACEIQ_APP_ROOT } : {}),
  needsFreshServer: serverSet === "all" || serverSet === "fresh",
  needsTunesServer: serverSet === "all" || serverSet === "tunes",
  needsTunesUnseededServer: serverSet === "all" || serverSet === "tunes-unseeded",
  needsSeededServer: serverSet === "all" || serverSet === "seeded",
  freshInstall: {
    port: process.env.PW_FRESH_INSTALL_PORT ?? "3118",
    clientPort: process.env.PW_FRESH_INSTALL_CLIENT_PORT ?? "4118",
    udpPort: process.env.PW_FRESH_INSTALL_UDP_PORT ?? "15318",
    dataDir: dataDir(process.env.PW_FRESH_INSTALL_DATA_DIR, resolve(playwrightDir, "test-data")),
  },
  tunes: {
    port: process.env.PW_TUNES_PORT ?? "3119",
    clientPort: process.env.PW_TUNES_CLIENT_PORT ?? "4119",
    udpPort: process.env.PW_TUNES_UDP_PORT ?? "15319",
    dataDir: dataDir(process.env.PW_TUNES_DATA_DIR, resolve(playwrightDir, "test-data-tunes")),
  },
  tunesUnseeded: {
    port: process.env.PW_TUNES_UNSEEDED_PORT ?? "3121",
    clientPort: process.env.PW_TUNES_UNSEEDED_CLIENT_PORT ?? "4121",
    udpPort: process.env.PW_TUNES_UNSEEDED_UDP_PORT ?? "15321",
    dataDir: dataDir(process.env.PW_TUNES_UNSEEDED_DATA_DIR, resolve(playwrightDir, "test-results", "test-data-tunes-unseeded")),
  },
  seeded: seededLanes[lane]!,
  seededLanes,
};
