import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import { createWorkerPool } from "@raceiq/worker-pool/pool";
import { resolveTrackScene } from "../../server/evo-scene/layouts";
import { indexVenue } from "../../server/evo-scene/world";
import { openEvoSceneArchive } from "../../server/evo-scene-install";
import { archiveDecoder, createEvoSceneResources } from "../../server/evo-scene-resources";
import { sceneRequest } from "../../server/scene-host";
import { installedCar, makeArchive, writeKspkg } from "../support/evo-install";

const trackId = JSON.stringify(["Brands Hatch", "GP"]);
const venuePath = `/api/replay/evo-scene/venue?trackId=${encodeURIComponent(trackId)}`;
const dir = mkdtempSync(join(tmpdir(), "scene-worker-pool-"));
const file = join(dir, "content.kspkg");
const { entries, read } = makeArchive(0, installedCar("fixture", "Fixture Coupe"));
writeKspkg(file, entries, read);
const indexed = indexVenue(read, resolveTrackScene(entries, read, trackId));
const previous = process.env.AC_EVO_KSPKG;

const jobNames: string[] = [];
const pool = createWorkerPool({
  createWorker: () => new Worker(new URL("../support/scene-pool-worker.ts", import.meta.url)),
  size: 2,
  isRecording: () => false,
  segmentsRevision: () => 0,
  subscribeLapInvalidation: () => () => {},
});

/** Set by a test to keep the next relayed job from reaching the pool. */
let hold: ((signal: AbortSignal) => Promise<void>) | undefined;

function holdNextJob() {
  const arrived = Promise.withResolvers<AbortSignal>();
  const released = Promise.withResolvers<void>();
  hold = async (signal) => {
    hold = undefined;
    arrived.resolve(signal);
    await released.promise;
  };
  return { arrived: arrived.promise, release: () => released.resolve() };
}

const posts = spyOn(Worker.prototype, "postMessage");

function sceneWorker(): Worker {
  const index = posts.mock.calls.findLastIndex(([message]) => (message as { type?: string }).type === "request");
  return posts.mock.contexts[index] as Worker;
}

async function venue(): Promise<{ resourceBase: string; meshCount: number }> {
  const response = await sceneRequest(venuePath);
  expect(response.status).toBe(200);
  return response.json();
}

const bytes = async (response: Response) => new Uint8Array(await response.arrayBuffer());

beforeAll(async () => {
  process.env.AC_EVO_KSPKG = file;
  installWorkerPool({
    async run(token, input, options) {
      jobNames.push(token.name);
      await hold?.(options!.signal!);
      return pool.run(token, input, options);
    },
    retireArchives: () => pool.retireArchives(),
  });
  // A scene worker keeps the environment it started with, and another test file may have started it.
  await sceneRequest(venuePath);
  await sceneWorker().terminate();
});

afterAll(async () => {
  await sceneWorker().terminate();
  posts.mockRestore();
  installWorkerPool(null);
  await pool.close();
  if (previous === undefined) delete process.env.AC_EVO_KSPKG;
  else process.env.AC_EVO_KSPKG = previous;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("assets relayed to the pool match decoding them directly, including decode failures", async () => {
  const { resourceBase, meshCount } = await venue();
  const archive = openEvoSceneArchive(file);
  try {
    const direct = createEvoSceneResources(indexed, archiveDecoder(archive));
    const statuses = new Set<number>();
    const assets = [...Array.from({ length: meshCount }, (_, id) => ["mesh", String(id)] as const), ["material", "0"] as const];
    for (const [kind, id] of assets) {
      const expected = await direct.resource(kind, id);
      const actual = await sceneRequest(`${resourceBase}/${kind}/${id}`);
      expect(actual.status).toBe(expected.status);
      expect(await bytes(actual)).toEqual(await bytes(expected));
      statuses.add(actual.status);
    }
    expect([...statuses].sort()).toEqual([200, 422]);
  } finally {
    archive.close();
  }
});

test("an installation changing during a load rejects the old assets", async () => {
  utimesSync(file, new Date(), new Date(Date.now() - 60_000));
  const { resourceBase } = await venue();
  const held = holdNextJob();
  const loading = sceneRequest(`${resourceBase}/mesh/0`);
  await held.arrived;
  utimesSync(file, new Date(), new Date(Date.now() + 60_000));
  held.release();
  const response = await loading;
  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ error: "EVO scene generation expired" });
  expect((await sceneRequest(`${resourceBase}/material/0`)).status).toBe(404);
});

test("the scene worker dying mid-load fails that request only, and the next load works", async () => {
  utimesSync(file, new Date(), new Date(Date.now() - 120_000));
  const before = await venue();
  const held = holdNextJob();
  const loading = sceneRequest(`${before.resourceBase}/mesh/0`);
  const failed = expect(loading).rejects.toThrow("Scene worker exited");
  const signal = await held.arrived;
  await sceneWorker().terminate();
  await failed;
  expect(signal.aborted).toBe(true);
  held.release();

  const after = await venue();
  expect(after.resourceBase).not.toBe(before.resourceBase);
  const archive = openEvoSceneArchive(file);
  try {
    const direct = createEvoSceneResources(indexed, archiveDecoder(archive));
    for (let id = 0; id < after.meshCount; id++) {
      const expected = await direct.resource("mesh", String(id));
      const actual = await sceneRequest(`${after.resourceBase}/mesh/${id}`);
      expect(await bytes(actual)).toEqual(await bytes(expected));
    }
  } finally {
    archive.close();
  }
});

test("scene requests are answered while a car is being built, and the built car is served again", async () => {
  const { resourceBase, meshCount } = await venue();
  const statuses = await Promise.all(Array.from({ length: meshCount }, async (_, id) => (await sceneRequest(`${resourceBase}/mesh/${id}`)).status));
  const mesh = `${resourceBase}/mesh/${statuses.indexOf(200)}`;
  const car = () => sceneRequest("/api/replay/evo-scene/car.glb?detail=full&carId=Fixture%20Coupe");
  jobNames.length = 0;
  const held = holdNextJob();
  const loading = car();
  await held.arrived;
  expect((await venue()).resourceBase).toBe(resourceBase);
  expect((await sceneRequest(mesh)).status).toBe(200);
  held.release();

  const first = await loading;
  expect(first.status).toBe(200);
  const built = await bytes(first);
  expect(new TextDecoder().decode(built.subarray(0, 4))).toBe("glTF");
  expect(await bytes(await car())).toEqual(built);
  expect(jobNames.filter((name) => name === "scene:evo-car")).toHaveLength(1);
});
