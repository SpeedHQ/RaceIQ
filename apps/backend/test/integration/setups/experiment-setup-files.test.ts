import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq } from "drizzle-orm";
import { db } from "@raceiq/db";
import { experimentVersions } from "@raceiq/db/schema";
import { onExperimentRunEvent, type ExperimentRunEvent } from "@raceiq/backend-core/experiments/run-events";
import { createExperiment, getExperiment } from "@raceiq/db/experiment-queries";
import { backfillSetupCopies, createExperimentVersion, getExperimentVersionSetupCopy } from "@raceiq/db/experiment-version-queries";
import { insertTune } from "@raceiq/db/tune-queries";
import { carSetupToKnobValues, carSlugFromPresetId } from "@raceiq/game-ac-evo/carsetup";
import { parseCarSetup } from "@raceiq/game-ac-evo/carsetup-wire";
import { WRITABLE_CARSETUP_KNOBS } from "@raceiq/game-ac-evo/carsetup-writer";
import { getAllAcEvoCars } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { getAcEvoSetupFolder, getAcEvoTracks, matchAcEvoSetupFolder } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { createSetupsRoutes } from "@raceiq/setups/server";
import { initServerGameAdapters } from "../../../src/games/init";
import { loadArmComparison } from "../../../src/experiments/comparison/load";
import { selectCleanLaps } from "../../../src/experiments/lap-evidence/selection";
import { resolveLapCorners } from "../../../src/tracks/corner-resolution";
import { getSetupsBaseDir, resolveGuardedSetupFile } from "../../../src/setups/file-guard";

initServerGameAdapters();

const fixture = (name: string) => readFileSync(join(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/carsetup", name));
const original = fixture("F1 default.carsetup");
const other = fixture("F1 default 2.carsetup");
const decoded = parseCarSetup(original)!;
const car = getAllAcEvoCars().find((candidate) => candidate.model === carSlugFromPresetId(decoded.presetId))!;
const tracks = [...getAcEvoTracks().values()];
const indy = tracks.find((track) => track.name === "Brands Hatch" && track.variant === "Indy")!;
const gp = tracks.find((track) => track.name === "Brands Hatch" && track.variant === "GP")!;

const home = mkdtempSync(join(tmpdir(), "raceiq-setup-files-"));
const base = join(home, "Saved Games", "ACE", "Car Setups");
const folder = join(base, car.name.trim(), "Brands Hatch");
const previousHome = process.env.RACEIQ_SETUP_HOME;

const services = { getSetupsBaseDir, resolveGuardedSetupFile, captureF1SetupFromLaps: async () => null, loadArmComparison, selectCleanLaps, resolveLapCorners };
const SETUP_SCAN_GAP_MS = 500;
const app = createSetupsRoutes(services);
const post = (body: unknown) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const scan = async (id: number) => (await (await app.request(`/api/experiments/${id}/setup-candidates`)).json() as { candidates: any[] }).candidates;
const settledScan = async (id: number) => {
  await scan(id);
  await Bun.sleep(SETUP_SCAN_GAP_MS + 50);
  return scan(id);
};

beforeAll(() => {
  process.env.RACEIQ_SETUP_HOME = home;
  mkdirSync(folder, { recursive: true });
});

afterAll(() => {
  if (previousHome === undefined) delete process.env.RACEIQ_SETUP_HOME;
  else process.env.RACEIQ_SETUP_HOME = previousHome;
  rmSync(home, { recursive: true, force: true });
});

test("Brands Hatch layouts share the game folder but not the track identity", () => {
  expect(getAcEvoSetupFolder(indy.id)).toBe("Brands Hatch");
  expect(getAcEvoSetupFolder(gp.id)).toBe("Brands Hatch");
  expect(matchAcEvoSetupFolder("Brands Hatch", indy.id)).toBe("shared-folder");
  expect(matchAcEvoSetupFolder("Imola", indy.id)).toBe("other-track");
});

describe("placing setups", () => {
  const place = (fileName: string, bytes: Buffer) => app.request("/api/tunes/place-setup",
    post({ gameId: "ac-evo", carName: car.name.trim(), trackName: "Brands Hatch", fileName, contentBase64: bytes.toString("base64") }));

  test("concurrent different content gets its own name and nothing is overwritten", async () => {
    const third = fixture("F1 default 3.carsetup");
    const results = await Promise.all([original, other, third].map(async (bytes) => (await place("race.carsetup", bytes)).json() as Promise<any>));
    expect(results.map((result) => result.fileName).sort()).toEqual(["race (2).carsetup", "race (3).carsetup", "race.carsetup"]);
    expect(results.map((result) => readFileSync(result.absolutePath).toString("base64")))
      .toEqual([original, other, third].map((bytes) => bytes.toString("base64")));
    const again = await place("race.carsetup", other);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ placed: false });
  });

  test("library setups report why they cannot be copied", async () => {
    const knobs = carSetupToKnobValues(decoded);
    const locked = Object.keys(knobs).find((knob) => !WRITABLE_CARSETUP_KNOBS.includes(knob))!;
    const insert = (name: string, settings: unknown) => insertTune({
      gameId: "ac-evo", name, author: "test", carId: car.name.trim(), category: "circuit", description: "",
      settings: JSON.stringify(settings), unitSystem: "metric",
    });
    const edited = await insert("edited", { ...knobs, [locked]: knobs[locked]! + 1, carSetupBase64: original.toString("base64") });
    const manual = await insert("manual", knobs);
    const apply = (id: number, useOriginal?: boolean) => app.request(`/api/tunes/${id}/place`, post({ trackFolder: "Brands Hatch", useOriginal }));

    expect(await (await apply(edited)).json()).toMatchObject({ code: "edits-not-exportable", fields: [locked] });
    expect(await (await apply(manual)).json()).toMatchObject({ code: "no-source-file" });
    const placed = await (await apply(edited, true)).json() as { absolutePath: string };
    expect(readFileSync(placed.absolutePath).equals(original)).toBe(true);
  });
});

describe("experiment versions", () => {
  const events: ExperimentRunEvent[] = [];
  let unsubscribe = () => {};
  beforeAll(() => {
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true });
    unsubscribe = onExperimentRunEvent((event) => events.push(event));
  });
  afterAll(() => unsubscribe());

  test("offers only stable files, keeps the base copy and restores it under a new name", async () => {
    const id = await createExperiment({ gameId: "ac-evo", name: "indy", carId: car.name.trim(), trackId: indy.id });
    const path = join(folder, "base.carsetup");
    writeFileSync(path, original.subarray(0, 20));
    expect(await scan(id)).toEqual([]);
    writeFileSync(path, original);
    const offered = await settledScan(id);
    expect(offered).toMatchObject([{ fileName: "base.carsetup", match: "shared-folder", change: "new", versionId: null }]);
    await scan(id);
    expect(events.filter((event) => event.kind === "setup-found" && event.experimentId === id)).toHaveLength(1);

    const version = await (await app.request(`/api/experiments/${id}/bases`, post({ setupPath: offered[0].path }))).json() as { id: number };
    expect((await getExperiment(id))!.headVersionId).toBe(version.id);

    writeFileSync(path, other);
    expect(await settledScan(id)).toMatchObject([{ change: "modified", versionId: version.id }]);
    expect((await getExperimentVersionSetupCopy(version.id))!.equals(original)).toBe(true);

    const restored = await (await app.request(`/api/experiments/${id}/versions/${version.id}/restore-setup`, { method: "POST" })).json() as { path: string };
    expect(restored.path.endsWith("base (2).carsetup")).toBe(true);
    expect(readFileSync(restored.path).equals(original)).toBe(true);
    expect(readFileSync(path).equals(other)).toBe(true);
  });

  test("saving an overwritten setup as a new version moves the tested setup to its own file", async () => {
    const id = await createExperiment({ gameId: "ac-evo", name: "overwritten", carId: car.name.trim(), trackId: indy.id });
    const path = join(folder, "tested.carsetup");
    writeFileSync(path, original);
    const addBase = async (parentVersionId?: number) =>
      await (await app.request(`/api/experiments/${id}/bases`, post({ setupPath: path, parentVersionId }))).json() as { id: number };
    const tested = await addBase();
    writeFileSync(path, other);
    const changed = await addBase(tested.id);

    const versions = await (await app.request(`/api/experiments/${id}/versions`)).json() as { id: number; setupPath: string }[];
    const fileOf = (versionId: number) => readFileSync(versions.find((version) => version.id === versionId)!.setupPath);
    expect(fileOf(tested.id).equals(original)).toBe(true);
    expect(fileOf(changed.id).equals(other)).toBe(true);
    expect(readFileSync(path).equals(other)).toBe(true);
  });

  test("backfill copies only a file that has not changed since its version was created", async () => {
    const id = await createExperiment({ gameId: "ac-evo", name: "backfill", carId: car.name.trim(), trackId: indy.id });
    const path = join(folder, "later.carsetup");
    writeFileSync(path, original);
    const version = await createExperimentVersion({ experimentId: id, version: 1, label: "v1", setupPath: path });
    const dropCopy = () => db.update(experimentVersions).set({ setupContent: null, setupSha256: null }).where(eq(experimentVersions.id, version)).run();
    await dropCopy();
    await backfillSetupCopies();
    expect((await getExperimentVersionSetupCopy(version))!.equals(original)).toBe(true);

    await dropCopy();
    writeFileSync(path, other);
    const later = new Date(Date.now() + 60_000);
    utimesSync(path, later, later);
    await backfillSetupCopies();
    expect(await getExperimentVersionSetupCopy(version)).toBeNull();
    const missing = await app.request(`/api/experiments/${id}/versions/${version}/restore-setup`, { method: "POST" });
    expect(missing.status).toBe(409);
  });

  test("an experiment cannot start from another car's setup", async () => {
    const path = join(folder, "own car.carsetup");
    writeFileSync(path, original);
    const wrong = getAllAcEvoCars().find((candidate) => candidate.id !== car.id)!;
    const response = await app.request("/api/experiments", post({ gameId: "ac-evo", name: "wrong", carId: wrong.name.trim(), trackId: indy.id, baseSetupPath: path }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "wrong-car" });
  });
});
