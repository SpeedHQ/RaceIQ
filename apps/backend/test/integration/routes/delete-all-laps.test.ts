import { expect, test } from "bun:test";
import { insertLap } from "@raceiq/backend-core/db/lap-mutation-queries";
import { getLaps } from "@raceiq/backend-core/db/lap-read-queries";
import { getSessions, insertSession } from "@raceiq/backend-core/db/session-queries";
import { resourceRoutes } from "../../../src/routes/laps/resource-routes";

test("DELETE /api/laps deletes every lap beyond the default page and removes the emptied session", async () => {
  const sessionId = await insertSession("delete-all-car", "delete-all-track", "fm-2023");
  for (let lapNumber = 1; lapNumber <= 201; lapNumber++) {
    await insertLap(sessionId, lapNumber, 90, true, null, 0, null, null, null, null, null);
  }

  const response = await resourceRoutes.request("/api/laps", { method: "DELETE" });

  expect(response.status).toBe(200);
  expect((await response.json() as { deleted: number }).deleted).toBeGreaterThanOrEqual(201);
  expect(await getLaps()).toEqual([]);
  expect((await getSessions("fm-2023")).some((session) => session.id === sessionId)).toBe(false);
}, 60_000);

test("POST /api/laps/bulk-delete removes only the chosen laps, and the session with its last lap", async () => {
  const sessionId = await insertSession("bulk-delete-car", "bulk-delete-track", "fm-2023");
  const lapIds: number[] = [];
  for (const lapNumber of [1, 2]) lapIds.push(await insertLap(sessionId, lapNumber, 90, true, null, 0, null, null, null, null, null));
  const remove = async (ids: number[]) => {
    const response = await resourceRoutes.request("/api/laps/bulk-delete", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) });
    expect(response.status).toBe(200);
    return await response.json();
  };
  const remainingLaps = async () => (await getLaps("fm-2023")).filter((lap) => lap.sessionId === sessionId).map((lap) => lap.id);
  const sessionExists = async () => (await getSessions("fm-2023")).some((session) => session.id === sessionId);

  expect(await remove([lapIds[0]!])).toEqual({ deleted: 1 });
  expect(await remainingLaps()).toEqual([lapIds[1]!]);
  expect(await sessionExists()).toBe(true);
  expect(await remove(lapIds)).toEqual({ deleted: 1 });
  expect(await remainingLaps()).toEqual([]);
  expect(await sessionExists()).toBe(false);
}, 60_000);
