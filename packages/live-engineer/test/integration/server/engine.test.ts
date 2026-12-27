import { createHash } from "node:crypto";
import { afterEach, expect, test } from "bun:test";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PocketTtsEngineAsset } from "@raceiq/live-engineer-core/engine-package";
import { createLiveEngineerEngineRoutes } from "../../../server/engine-routes";
import { createLiveEngineerEngineService } from "../../../server/engine-service";
import { resolvePocketTtsExecutable } from "../../../server/pocket-tts-executable";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

const engineBytes = new Uint8Array([7, 7, 7]);
const archiveBytes = await new Bun.Archive({ "engine/pocket-tts.exe": engineBytes }, { format: "zip" }).bytes();
const asset: PocketTtsEngineAsset = { name: "engine.zip", sha256: createHash("sha256").update(archiveBytes).digest("hex"), format: "zip", executable: "engine/pocket-tts.exe" };

async function harness(options: { body?: Uint8Array<ArrayBuffer>; gate?: Promise<void>; pocketTtsPath?: string; asset?: PocketTtsEngineAsset | null; onPath?: string | null } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "raceiq-engine-"));
  const server = Bun.serve({
    port: 0,
    async fetch() {
      await options.gate;
      return new Response(new Blob([options.body ?? archiveBytes]));
    },
  });
  cleanups.push(() => server.stop(true), () => rm(directory, { recursive: true, force: true }));
  const installRoot = join(directory, "pocket-tts");
  const service = createLiveEngineerEngineService({
    installRoot,
    releaseBase: `http://127.0.0.1:${server.port}`,
    asset: options.asset === undefined ? asset : options.asset,
    platform: "win32",
    loadSettings: () => ({ pocketTtsPath: options.pocketTtsPath ?? "" }),
    resolveOnPath: () => options.onPath ?? null,
  });
  const app = createLiveEngineerEngineRoutes(service);
  return { directory, installRoot, service, app };
}

test("missing engine installs, verifies and resolves the installed executable", async () => {
  const h = await harness();
  expect(h.service.getStatus()).toEqual({ state: "missing", version: "3.3.0" });
  const response = await h.app.fetch(new Request("http://localhost/api/live-engineer/engine/install", { method: "POST" }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ state: "installed", version: "3.3.0", source: "installed" });
  const executable = h.service.installedExecutable();
  expect(executable).toBe(join(h.installRoot, "3.3.0", "engine", "pocket-tts.exe"));
  expect(existsSync(executable!)).toBe(true);
  expect(await (await h.app.fetch(new Request("http://localhost/api/live-engineer/engine"))).json()).toMatchObject({ state: "installed", source: "installed" });
});

test("checksum mismatch is rejected and nothing is installed", async () => {
  const h = await harness({ body: new Uint8Array([1, 2, 3]) });
  const status = await h.service.install();
  expect(status.state).toBe("missing");
  expect(status.error).toContain("SHA-256 mismatch");
  expect(h.service.installedExecutable()).toBeNull();
  expect(await readdir(h.installRoot).catch(() => [])).toEqual([]);
});

test("concurrent install returns 409 while installing and status reports installing", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const h = await harness({ gate });
  const post = () => h.app.fetch(new Request("http://localhost/api/live-engineer/engine/install", { method: "POST" }));
  const first = post();
  await Bun.sleep(50);
  expect(h.service.getStatus().state).toBe("installing");
  const second = await post();
  expect(second.status).toBe(409);
  expect(await second.json()).toEqual({ error: "install-in-progress" });
  release();
  expect((await first).status).toBe(200);
  expect(h.service.getStatus().state).toBe("installed");
});

test("unsupported platform reports unsupported and install downloads nothing", async () => {
  const h = await harness({ asset: null });
  expect(h.service.getStatus()).toEqual({ state: "unsupported", version: "3.3.0" });
  expect(await h.service.install()).toEqual({ state: "unsupported", version: "3.3.0" });
  expect(await readdir(h.directory)).toEqual([]);
});

test("a configured path outranks an installed engine, which outranks PATH", async () => {
  const h = await harness({ onPath: "/usr/bin/pocket-tts" });
  expect(h.service.getStatus()).toEqual({ state: "installed", version: "3.3.0", source: "path" });
  await h.service.install();
  expect(h.service.getStatus()).toMatchObject({ source: "installed" });
  const configured = join(h.directory, "custom-tts");
  await writeFile(configured, "");
  const resolve = (path: string) => resolvePocketTtsExecutable(path, () => "/usr/bin/pocket-tts", () => h.service.installedExecutable());
  expect(resolve(configured)).toEqual({ path: configured, source: "configured" });
  expect(resolve("")).toEqual({ path: h.service.installedExecutable()!, source: "installed" });
  expect(resolvePocketTtsExecutable("", () => "/usr/bin/pocket-tts", () => null)).toEqual({ path: "/usr/bin/pocket-tts", source: "path" });
  expect(resolve(join(h.directory, "absent"))).toEqual({ detail: `${join(h.directory, "absent")} does not exist` });
  expect(resolvePocketTtsExecutable("", () => null, () => null)).toHaveProperty("detail");
});
