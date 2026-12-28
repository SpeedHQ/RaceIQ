import { afterEach, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { experiments, laps, sessions } from "@raceiq/db/schema";
import { getAcEvoTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { createSetupsRoutes } from "@raceiq/setups/server";
import { initServerGameAdapters } from "../../../src/games/init";
import { loadArmComparison } from "../../../src/experiments/comparison/load";
import { selectCleanLaps } from "../../../src/experiments/lap-evidence/selection";
import { resolveLapCorners } from "../../../src/tracks/corner-resolution";
import { getSetupsBaseDir, resolveGuardedSetupFile } from "../../../src/setups/file-guard";

initServerGameAdapters();

const app = createSetupsRoutes({ getSetupsBaseDir, resolveGuardedSetupFile, captureF1SetupFromLaps: async () => null, loadArmComparison, selectCleanLaps, resolveLapCorners });
const evoTrack = [...getAcEvoTracks().values()][0]!.id;
const experimentIds: number[] = [];
const sessionIds: number[] = [];

async function call<T>(method: string, path: string, body?: unknown, status = 200): Promise<T> {
  const response = await app.request(`/api/experiments${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  expect(response.status, `${method} ${path}`).toBe(status);
  return await response.json() as T;
}

async function create(gameId: string, trackId: string, baseSetupPath: string | null = null) {
  const created = await call<{ id: number; headVersionId: number | null }>("POST", "", { gameId, name: `Lifecycle ${gameId}`, carId: "lifecycle-car", trackId, focus: "car", baseSetupPath }, 201);
  experimentIds.push(created.id);
  return created;
}

afterEach(async () => {
  if (sessionIds.length) {
    await db.delete(laps).where(inArray(laps.sessionId, sessionIds)).run();
    await db.delete(sessions).where(inArray(sessions.id, sessionIds)).run();
  }
  if (experimentIds.length) await db.delete(experiments).where(inArray(experiments.id, experimentIds)).run();
  sessionIds.length = 0;
  experimentIds.length = 0;
});

test.each([["acc", "monza", "C:/Setups/base.json"], ["ac-evo", evoTrack, "C:/Setups/base.carsetup"]])("%s: an experiment created from a setup opens with that setup as v1", async (gameId, trackId, setupPath) => {
  const created = await create(gameId, trackId, setupPath);
  const versions = await call<{ id: number }[]>("GET", `/${created.id}/versions`);
  expect(versions).toMatchObject([{ id: created.headVersionId, version: 1, label: "v1", setupPath, kind: "setup", status: "active" }]);
});

test.each([["acc", "monza"], ["ac-evo", evoTrack], ["f1-2025", "1"]])("%s: versions, focus, imported laps and undo work together until the experiment is archived", async (gameId, trackId) => {
  const { id, headVersionId } = await create(gameId, trackId);
  expect([headVersionId, await call<unknown[]>("GET", `/${id}/versions`)]).toEqual([null, []]);
  const first = await call<{ id: number }>("POST", `/${id}/versions`, { label: "v1" }, 201);
  const second = await call<{ id: number }>("POST", `/${id}/versions`, { label: "v2", parentVersionId: first.id }, 201);
  expect(await call("GET", `/${id}/arm-comparison?a=${first.id}&b=${second.id}&metric=lapTimeSec`)).toMatchObject({ a: { n: 0 }, b: { n: 0 } });

  await call("PATCH", `/${id}/focus`, { focus: "driver", note: "Work on braking" });
  expect((await call<object[]>("GET", `/${id}/focus-history`)).at(-1)).toMatchObject({ focus: "driver", note: "Work on braking" });

  const session = await db.insert(sessions).values({ gameId, carId: "lifecycle-car", trackId }).returning({ id: sessions.id }).get();
  sessionIds.push(session!.id);
  const lap = await db.insert(laps).values({ sessionId: session!.id, lapNumber: 1, lapTime: 90, isValid: true }).returning({ id: laps.id }).get();
  const lapId = lap!.id;
  const importable = async () => (await call<{ id: number }[]>("GET", `/${id}/importable-laps`)).map((candidate) => candidate.id);
  expect(await importable()).toEqual([lapId]);
  expect(await call("POST", `/${id}/import-laps`, { lapIds: [lapId], experimentVersionId: first.id }, 201)).toEqual({ importedIds: [lapId] });
  expect(await importable()).toEqual([]);
  await call("POST", `/${id}/import-laps`, { lapIds: [lapId] }, 409);
  // An F1 lap goes to the version that has its own setup; this lap recorded none.
  const versionOfLap = gameId === "f1-2025" ? null : first.id;
  expect(await db.select({ experimentId: laps.experimentId, versionId: laps.experimentVersionId }).from(laps).where(eq(laps.id, lapId)).get()).toEqual({ experimentId: id, versionId: versionOfLap });

  const statusOfSecond = async (query = "") => (await call<{ id: number; status: string }[]>("GET", `/${id}/versions${query}`)).find((version) => version.id === second.id)?.status;
  await call("POST", `/${id}/versions/${second.id}/delete`);
  expect([await statusOfSecond(), await statusOfSecond("?includeDeleted=1")]).toEqual([undefined, "deleted"]);
  await call("POST", `/${id}/undo`);
  expect(await statusOfSecond()).toBe("active");
  await call("POST", `/${id}/undo`);
  expect(await importable()).toEqual([lapId]);
  expect(await call<object[]>("GET", `/${id}/actions`)).toMatchObject([{ kind: "delete", undone: true }, { kind: "import-laps", undone: true }]);

  await call("PATCH", `/${id}`, { status: "archived" });
  const ids = async (query: string) => (await call<{ id: number }[]>("GET", `?gameId=${gameId}${query}`)).map((experiment) => experiment.id);
  expect(await ids("")).not.toContain(id);
  expect(await ids("&includeArchived=true")).toContain(id);
});
