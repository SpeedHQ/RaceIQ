import { mkdirSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, resolve } from "node:path";
import { parseArgs } from "node:util";

const USAGE = "Usage: bun run test:fuzz [path, e.g. /f125/tracks] [--minutes 5] [--headed]";
const SERVER_PORT = "3918";
const CLIENT_PORT = "4918";
const CLIENT_URL = `http://127.0.0.1:${CLIENT_PORT}`;
const READY_URLS = [`http://127.0.0.1:${SERVER_PORT}/api/settings`, CLIENT_URL];
const e2eDir = resolve(import.meta.dirname, "..");

// A random click may save a key; this keeps the app away from the developer's real keychain.
const NO_KEYCHAIN = [
  "sandbox-exec",
  "-p",
  '(version 1)(allow default)(deny process-exec (literal "/usr/bin/security") (literal "/usr/bin/swift"))',
];

function readArgs(): { path: string; minutes: number; headed: boolean } {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { minutes: { type: "string", default: "5" }, headed: { type: "boolean", default: false } },
  });
  const path = positionals[0] ?? "/";
  const minutes = Number(values.minutes);
  if (positionals.length > 1 || !path.startsWith("/") || !Number.isInteger(minutes) || minutes < 1) throw new Error(USAGE);
  return { path, minutes, headed: values.headed };
}

const answers = (url: string) => fetch(url).then((response) => response.ok, () => false);

function startServer(home: string, logPath: string) {
  const log = openSync(logPath, "w");
  return Bun.spawn([...(process.platform === "darwin" ? NO_KEYCHAIN : []), process.execPath, "support/server/start-dev-server.ts"], {
    cwd: e2eDir,
    detached: true,
    stdout: log,
    stderr: log,
    // Only these variables: the developer's shell may hold AI keys.
    env: {
      PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
      HOME: home,
      TMPDIR: tmpdir(),
      LANG: "en_US.UTF-8",
      NODE_ENV: "test",
      RACEIQ_E2E: "1",
      RACEIQ_DISABLE_TRAY: "1",
      RACEIQ_DISABLE_INSTALL_DISCOVERY: "1",
      RACEIQ_SETUP_HOME: resolve(home, "setup-home"),
      PW_ACCESS_MODE: "disabled",
      PW_SKIP_STARTUP_SPLIT_MIGRATION: "1",
      PW_SEED_SCREENSHOTS: "1",
      F1_25_DIR: "",
      AC_EVO_KSPKG: "",
      DATA_DIR: resolve(home, "test-data"),
      SERVER_PORT,
      CLIENT_PORT,
      UDP_PORT: "15918",
    },
  });
}

async function main(): Promise<number> {
  const { path, minutes, headed } = readArgs();
  if (process.platform === "win32") throw new Error("Bombadil has no Windows build. Run test:fuzz in WSL, on macOS or on Linux.");
  if ((await Promise.all(READY_URLS.map(answers))).some(Boolean)) throw new Error(`Port ${SERVER_PORT} or ${CLIENT_PORT} is in use. Is another test:fuzz running?`);

  const name = new Date().toISOString().replace(/[:.]/g, "-");
  const results = resolve(e2eDir, "fuzz-results");
  const trace = resolve(results, name);
  const serverLog = `${trace}-server.log`;
  mkdirSync(results, { recursive: true });
  const home = mkdtempSync(resolve(tmpdir(), "raceiq-fuzz-"));
  const server = startServer(home, serverLog);
  let interrupted = false;
  const interrupt = () => { interrupted = true; };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);

  try {
    console.log("Starting RaceIQ with test data…");
    const deadline = Date.now() + 180_000;
    while (!(await Promise.all(READY_URLS.map(answers))).every(Boolean)) {
      if (interrupted) return 130;
      if (server.exitCode !== null || Date.now() > deadline) throw new Error(`RaceIQ did not start; see ${serverLog}`);
      await Bun.sleep(500);
    }
    const fuzz = Bun.spawn([
      process.execPath, "run", "bombadil", "browser", "test",
      ...(headed ? [] : ["--headless"]),
      "--time-limit", `${minutes}m`,
      "--width", "1440", "--height", "900",
      "--output-path", trace,
      "--allow-url", `${CLIENT_URL}${path}*`,
      `${CLIENT_URL}${path}`,
      "fuzz/spec.ts",
    ], { cwd: e2eDir, stdio: ["inherit", "inherit", "inherit"] });
    const stopFuzz = () => fuzz.kill();
    process.once("SIGINT", stopFuzz);
    process.once("SIGTERM", stopFuzz);
    const code = await fuzz.exited;
    console.log(`Server log: ${serverLog}`);
    return interrupted ? 130 : code;
  } finally {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      // The server group has already exited.
    }
    await server.exited;
    rmSync(home, { recursive: true, force: true });
  }
}

process.exitCode = await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  return 1;
});
