import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../../../..");
const SCRIPT = `
  import { bootServer } from "./apps/backend/src/runtime/boot";
  import { getOnlineService } from "./apps/backend/src/integrations/online";
  const server = await bootServer({ httpPort: 0, udpPort: 0, recordingGameId: null });
  const status = async (path) => (await fetch("http://127.0.0.1:" + server.httpServer.port + path)).status;
  await fetch("http://127.0.0.1:" + server.httpServer.port + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: null, exposureConfirmed: true }) });
  const routes = [await status("/api/online/state"), await status("/api/driver-bindings"), await status("/api/settings")];
  const worker = await getOnlineService().getState().then(() => "running", () => "none");
  console.log("RESULT " + JSON.stringify({ routes, worker }));
  process.exit(0);
`;

async function boot(preload: string[]) {
  const dataDir = await mkdtemp(join(tmpdir(), "raceiq-leaderboard-off-"));
  try {
    const child = Bun.spawn([process.execPath, ...preload.flatMap((file) => ["--preload", file]), "-e", SCRIPT], {
      cwd: ROOT, stdout: "pipe", stderr: "pipe",
      env: { ...process.env, DATA_DIR: dataDir, NODE_ENV: "test", SERVER_HOST: "127.0.0.1", SERVER_PASSWORD: "", SERVER_ALLOWED_ORIGINS: "",
        RACEIQ_TEST_MODE: "0", RACEIQ_LIVE_WORKER: "0", DB_IN_MEMORY: "0", RACEIQ_E2E: "1", RACEIQ_E2E_ONLINE_ORIGIN: "http://127.0.0.1:1",
        RACEIQ_LAUNCHER_OPENS_BROWSER: "1", RACEIQ_DISABLE_TRAY: "1" },
    });
    const [output, errors] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const result = output.match(/RESULT (.*)/)?.[1];
    if (!result) throw new Error(`Backend did not start:\n${output}\n${errors}`);
    return JSON.parse(result);
  } finally { await rm(dataDir, { recursive: true, force: true }); }
}

test("with the leaderboard switched off the online worker never starts and its routes do not exist", async () => {
  expect(await boot([])).toEqual({ routes: [200, 200, 200], worker: "running" });
  expect(await boot([join(import.meta.dir, "../../support/runtime/leaderboard-off.ts")])).toEqual({ routes: [404, 404, 200], worker: "none" });
}, 90_000);
