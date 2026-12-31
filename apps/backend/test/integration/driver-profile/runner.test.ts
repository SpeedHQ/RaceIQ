import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { deleteSession } from "@raceiq/backend-core/db/session-queries";
import { db } from "@raceiq/db";
import { driverProfileRuns, driverProfiles } from "@raceiq/db/schema";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";
import { driverProfilerAgent } from "../../../src/ai/agents";
import { driverProfilePoolKey, runDriverProfile } from "../../../src/driver-profile/runner";
import { initServerGameAdapters } from "../../../src/games/init";
import { driverRoutes } from "../../../src/routes/driver-routes";
import { createBackendWorkerPool } from "../../../src/worker-pool/create";
import { installWorkerPool } from "@raceiq/worker-pool/client";
import { recordFmSession } from "../../support/driver-profile/fm-recording";

const workerPool = createBackendWorkerPool({ size: 1 });
beforeAll(() => installWorkerPool(workerPool));
afterAll(async () => {
  installWorkerPool(null);
  await workerPool.close();
});

describe("driver profile runner", () => {
  test("provider configuration remains ready when background scheduling is off", async () => {
    const settingsPath = `${process.env.DATA_DIR ?? "./data"}/settings.json`;
    const original = existsSync(settingsPath) ? readFileSync(settingsPath, "utf8") : null;
    writeFileSync(settingsPath, JSON.stringify({ driverProfileProvider: "openai-compatible", driverProfileModel: "test-model", driverProfileBackgroundEnabled: false }));
    try {
      const response = await driverRoutes.request("/api/drivers/profile/runs", {
        headers: { "X-Game-Id": "fm-2023" },
      });
      expect(await response.json()).toMatchObject({ state: "disabled", enabled: false, configured: true });
    } finally {
      if (original === null) writeFileSync(settingsPath, "{}\n");
      else writeFileSync(settingsPath, original);
    }
  });

  test("run history requires an explicit game header", async () => {
    const response = await driverRoutes.request("/api/drivers/profile/runs");
    expect(response.status).toBe(400);
  });

  test("profile GET returns only global fingerprint and game name", async () => {
    const response = await driverRoutes.request("/api/drivers/profile?carId=42&trackId=7", {
      headers: { "X-Game-Id": "fm-2023" },
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Object.keys(body).sort()).toEqual(["fingerprint", "gameName"]);
  });

  test("run history ignores no scoped identity and reports disabled background state", async () => {
    const response = await driverRoutes.request("/api/drivers/profile/runs?carId=42&trackId=7", {
      headers: { "X-Game-Id": "fm-2023" },
    });
    const body = await response.json();
    expect(body).toMatchObject({
      state: "not-configured",
      enabled: false,
      configured: false,
      scope: { gameId: "fm-2023" },
    });
    expect(body.scope).not.toHaveProperty("carId");
  });

  test("legacy profile generation and delete routes are removed", async () => {
    const headers = { "X-Game-Id": "fm-2023" };
    expect((await driverRoutes.request("/api/drivers/profile", { method: "POST", headers })).status).toBe(404);
    expect((await driverRoutes.request("/api/drivers/profile", { method: "DELETE", headers })).status).toBe(404);
  });

  test("pool key is versioned and includes only newest 60 IDs before sorting", () => {
    const newest = Array.from({ length: 60 }, (_, index) => 1000 - index);
    const withOldTail = [...newest, 1, 2, 3];
    expect(driverProfilePoolKey(newest)).toBe(driverProfilePoolKey(withOldTail));
    expect(driverProfilePoolKey(newest)).not.toBe(driverProfilePoolKey([999, ...newest.slice(1)]));
  });

  test("runs from the previous prompt no longer match the pool key", () => {
    const previous = createHash("sha1").update("driver-trend-summary-v1|1,2").digest("hex").slice(0, 16);
    expect(driverProfilePoolKey([2, 1])).not.toBe(previous);
  });

  test("unknown or repeated fault ids fail the run and keep the last good summary", async () => {
    initServerGameAdapters();
    const settingsPath = `${process.env.DATA_DIR ?? "./data"}/settings.json`;
    const original = existsSync(settingsPath) ? readFileSync(settingsPath, "utf8") : null;
    writeFileSync(settingsPath, JSON.stringify({ driverProfileProvider: "openai-compatible", driverProfileModel: "test-model" }));
    const { sessionId } = await recordFmSession([{ frames: 60, coastFrames: 60 }]);
    const generate = spyOn(driverProfilerAgent, "generate");
    try {
      await attributeSessionToSelf(sessionId);
      const run = (...faultIds: string[]) => {
        generate.mockImplementation((async () => ({
          text: JSON.stringify({ headline: "h", summary: "s", advice: faultIds.map((faultId) => ({ faultId, action: "a" })) }),
        })) as never);
        return runDriverProfile({ gameId: "fm-2023" }, { force: true });
      };
      const storedPlan = async () => (await db.select().from(driverProfiles).where(eq(driverProfiles.gameId, "fm-2023")).get())?.plan;

      expect((await run("driving-coasting")).status).toBe("succeeded");
      const good = await storedPlan();
      expect((await run("driving-brake-drag")).status).toBe("failed");
      expect((await run("driving-coasting", "driving-coasting")).status).toBe("failed");
      expect(await storedPlan()).toBe(good);
    } finally {
      generate.mockRestore();
      await db.delete(driverProfileRuns).where(eq(driverProfileRuns.gameId, "fm-2023")).run();
      await db.delete(driverProfiles).where(eq(driverProfiles.gameId, "fm-2023")).run();
      await deleteSession(sessionId);
      writeFileSync(settingsPath, original ?? "{}\n");
    }
  });
});
