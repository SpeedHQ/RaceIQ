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
