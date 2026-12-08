import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { assertHealthy, backendRunning, installDir, killEverything, launchApp, startXvfb, waitFor } from "./desktop-smoke";

// Usage: desktop-update-smoke.ts <old-installer|old-AppImage> <new-artifact> <new-version> <published-version> [port]
// <old-*> is built at a lower version with the updater endpoint pointed at http://127.0.0.1:<port>/latest.json.
// The dashboard asks GitHub which release is latest, so the served manifest advertises <published-version>;
// the payload is this run's real, key-signed artifact, whose true version must show after the restart.
const [oldArg, newArg, newVersion, publishedVersion, portArg] = process.argv.slice(2);
if (!oldArg || !newArg || !newVersion || !publishedVersion) {
  throw new Error("Usage: desktop-update-smoke.ts <old-installer|old-AppImage> <new-artifact> <new-version> <published-version> [port]");
}
const port = Number(portArg ?? 8787);
const IS_WINDOWS = process.platform === "win32";
const platformKey = IS_WINDOWS ? "windows-x86_64" : "linux-x86_64";
const newArtifact = resolve(newArg);
const assetName = basename(newArtifact);
const signature = readFileSync(`${newArtifact}.sig`, "utf8").trim();

const server = Bun.serve({
  port,
  hostname: "127.0.0.1",
  fetch: (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/latest.json") {
      return Response.json({
        version: publishedVersion,
        notes: "update smoke",
        pub_date: new Date().toISOString(),
        platforms: { [platformKey]: { url: `http://127.0.0.1:${port}/${assetName}`, signature } },
      });
    }
    if (pathname === `/${assetName}`) return new Response(Bun.file(newArtifact));
    return new Response("not found", { status: 404 });
  },
});

const dataDir = mkdtempSync(join(tmpdir(), "raceiq-update-data-"));
const xvfb = startXvfb();
let failure: unknown;
try {
  let executable: string;
  if (IS_WINDOWS) {
    const install = Bun.spawnSync([resolve(oldArg), "/S"]);
    if (install.exitCode !== 0) throw new Error("Old installer failed");
    executable = join(installDir, "RaceIQ.exe");
    killEverything();
  } else {
    const dir = join(mkdtempSync(join(tmpdir(), "raceiq-old-")), "app");
    mkdirSync(dir);
    executable = join(dir, basename(oldArg));
    copyFileSync(resolve(oldArg), executable);
    chmodSync(executable, 0o755);
  }

  const app = await launchApp(executable, dataDir);
  await assertHealthy(app.url);
  const before = (await (await fetch(`${app.url}/api/version`)).json()) as { current: string };
  const check = (await (await fetch(`${app.url}/api/update/check`, { method: "POST" })).json()) as { updateAvailable?: boolean };
  if (!check.updateAvailable) throw new Error(`Dashboard reports no update from ${before.current}: ${JSON.stringify(check)}`);
  const apply = await fetch(`${app.url}/api/update/apply`, { method: "POST" });
  if (apply.status >= 400) throw new Error(`POST /api/update/apply returned ${apply.status}: ${await apply.text()}`);

  await waitFor(`app to restart as v${newVersion}`, 240000, async () => {
    try {
      const { current } = (await (await fetch(`${app.url}/api/version`)).json()) as { current: string };
      return current === newVersion;
    } catch {
      return false;
    }
  });
  console.log(`PASS update round trip: ${before.current} -> ${newVersion}`);
} catch (error) {
  failure = error;
} finally {
  killEverything();
  await waitFor("backend process to exit", 30000, () => !backendRunning()).catch(() => {});
  xvfb?.kill();
  server.stop(true);
  rmSync(dataDir, { recursive: true, force: true });
}
if (failure) {
  console.error(failure instanceof Error ? failure.message : failure);
  process.exit(1);
}
