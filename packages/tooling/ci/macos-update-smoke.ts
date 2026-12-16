import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

// Installs a signed release archive into an older build through the dashboard's update API.
// The old build must point its updater at http://127.0.0.1:47821/latest.json.
const [oldAppArg, archiveArg, newVersion] = process.argv.slice(2);
if (!oldAppArg || !archiveArg || !newVersion) {
  throw new Error("Usage: bun packages/tooling/ci/macos-update-smoke.ts <old RaceIQ.app> <new .app.tar.gz> <new-version>");
}
const MANIFEST_PORT = 47821;
const archive = resolve(archiveArg);
const signature = readFileSync(`${archive}.sig`, "utf8").trim();
// Tauri refuses to start from a path containing a symlink, and macOS's /var and /tmp are symlinks.
const workDir = realpathSync(mkdtempSync(join(tmpdir(), "raceiq-update-smoke-")));
const app = join(workDir, "RaceIQ.app");
cpSync(resolve(oldAppArg), app, { recursive: true, verbatimSymlinks: true });

const updateServer = Bun.serve({
  port: MANIFEST_PORT,
  hostname: "127.0.0.1",
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/latest.json") {
      return Response.json({
        version: newVersion,
        notes: "Update smoke",
        pub_date: new Date().toISOString(),
        platforms: { "darwin-aarch64": { url: `http://127.0.0.1:${MANIFEST_PORT}/${basename(archive)}`, signature } },
      });
    }
    if (pathname === `/${basename(archive)}`) return new Response(Bun.file(archive));
    return new Response("Not found", { status: 404 });
  },
});

function freePort() {
  const probe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
  const { port } = probe;
  probe.stop(true);
  return port;
}

const port = freePort();
const base = `http://127.0.0.1:${port}`;

async function waitFor<T>(label: string, timeoutMs: number, probe: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value !== undefined) return value;
    } catch (error) {
      last = error;
    }
    await Bun.sleep(1000);
  }
  throw new Error(`Timed out waiting for ${label}${last ? `: ${last}` : ""}`);
}

async function version() {
  const response = await fetch(`${base}/api/version`);
  if (!response.ok) throw new Error(`GET /api/version ${response.status}`);
  return (await response.json()) as { current: string; latest: string | null; updateAvailable: boolean };
}

const host = Bun.spawn([join(app, "Contents/MacOS/raceiq-desktop")], {
  env: { ...process.env, SERVER_PORT: String(port), RACEIQ_DESKTOP_DATA_DIR: join(workDir, "data") },
  stdout: "inherit",
  stderr: "inherit",
});

async function stopApp() {
  // app.restart() replaces the spawned host, so match every process running from the temporary copy.
  Bun.spawnSync(["pkill", "-TERM", "-f", workDir]);
  await Promise.race([host.exited, Bun.sleep(15_000)]);
  Bun.spawnSync(["pkill", "-KILL", "-f", workDir]);
}

try {
  await waitFor("old app backend", 120_000, async () => ((await fetch(`${base}/api/auth/status`)).ok ? true : undefined));
  // A fresh data directory gates the API behind first-run access setup; keep the loopback dashboard passwordless.
  const setup = await fetch(`${base}/api/auth/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ password: null, exposureConfirmed: true }),
  });
  if (!setup.ok) throw new Error(`POST /api/auth/setup ${setup.status}: ${await setup.text()}`);
  const before = await version();
  if (before.current === newVersion) throw new Error(`Old app already reports ${newVersion}`);
  console.log(`Old app running v${before.current}`);

  await fetch(`${base}/api/update/check`, { method: "POST" });
  await waitFor(`update ${newVersion} to be offered`, 60_000, async () => {
    const state = await version();
    return state.updateAvailable && state.latest === newVersion ? state : undefined;
  });

  const apply = await fetch(`${base}/api/update/apply`, { method: "POST" });
  if (apply.status !== 204) throw new Error(`POST /api/update/apply ${apply.status}: ${await apply.text()}`);
  console.log("Host is installing the update");

  await waitFor(`relaunched app to report v${newVersion}`, 300_000, async () => {
    const state = await version();
    return state.current === newVersion ? state : undefined;
  });
  console.log(`Updated in place to v${newVersion}`);
} finally {
  await stopApp();
  updateServer.stop(true);
  rmSync(workDir, { recursive: true, force: true });
}
