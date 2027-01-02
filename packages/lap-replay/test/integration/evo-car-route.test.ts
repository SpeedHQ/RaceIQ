import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retireWorkerArchives, runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { evoSceneRoutes } from "../../server/evo-scene-routes";
import { sceneWorkerJobs } from "../../server/scene-worker-jobs";
import { installedCar, makeArchive, writeKspkg } from "../support/evo-install";

const dir = mkdtempSync(join(tmpdir(), "evo-car-route-"));
const file = join(dir, "content.kspkg");
const previous = process.env.AC_EVO_KSPKG;
let builds = 0;
/** Runs once, before the next build. */
let beforeBuild: (() => void) | undefined;
let modified = Date.now() - 3_600_000;

function changeInstallation(): void {
  modified += 60_000;
  utimesSync(file, new Date(), new Date(modified));
}

const car = (query = "&detail=full") => evoSceneRoutes.request(`/api/replay/evo-scene/car.glb?carId=Fixture%20Coupe${query}`);

beforeAll(() => {
  const { entries, read } = makeArchive(0, installedCar("fixture", "Fixture Coupe"));
  writeKspkg(file, entries, read);
  process.env.AC_EVO_KSPKG = file;
  runWorkerJobsInline(sceneWorkerJobs.map((job) => job.token.name !== "scene:evo-car" ? job : {
    ...job,
    run(input: unknown) {
      builds++;
      const before = beforeBuild;
      beforeBuild = undefined;
      before?.();
      return job.run(input);
    },
  }));
});

beforeEach(() => {
  changeInstallation();
  builds = 0;
});

afterAll(async () => {
  // A changed installation makes the routes close the archive before its folder is removed.
  process.env.AC_EVO_KSPKG = join(dir, "absent.kspkg");
  await car();
  retireWorkerArchives();
  runWorkerJobsInline(null);
  if (previous === undefined) delete process.env.AC_EVO_KSPKG;
  else process.env.AC_EVO_KSPKG = previous;
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

test("simultaneous and later requests share one build per level of detail", async () => {
  const responses = [...await Promise.all([car(), car()]), await car()];
  expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
  expect(builds).toBe(1);
  expect((await car("")).status).toBe(200);
  expect(builds).toBe(2);
});

test("names the livery sheets of a car and the presets that show an external livery", async () => {
  const livery = (carId: string) => evoSceneRoutes.request(`/api/replay/evo-scene/livery.json?carId=${encodeURIComponent(carId)}`);
  const response = await livery("Fixture Coupe");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    model: "ks_fixture",
    slots: ["EXT_SKIN", "EXT_SKIN_2"],
    presets: ["content\\cars\\ks_fixture\\presets\\plain.visualcarpreset"],
  });
  expect((await livery("Unknown Roadster")).status).toBe(404);
});

test("a car is built again after the game's files change", async () => {
  await car();
  changeInstallation();
  expect((await car()).status).toBe(200);
  expect(builds).toBe(2);
});

test("a car built while the game's files change is neither served nor kept", async () => {
  beforeBuild = changeInstallation;
  expect((await car()).status).toBe(503);
  expect((await car()).status).toBe(200);
  expect(builds).toBe(2);
});

test("a build that fails because the game's files changed reports the change", async () => {
  beforeBuild = () => {
    changeInstallation();
    throw new Error("Unreadable car");
  };
  expect((await car()).status).toBe(503);
  expect((await car()).status).toBe(200);
});

test("a failed build is tried again on the next request", async () => {
  beforeBuild = () => { throw new Error("Unreadable car"); };
  expect((await car()).status).toBe(422);
  expect((await car()).status).toBe(200);
});
