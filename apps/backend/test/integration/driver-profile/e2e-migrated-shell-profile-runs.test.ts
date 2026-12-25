import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

import { driverRoutes } from "../../../src/routes/driver-routes";

const GAMES = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing"] as const;

describe("driver profile runs POST", () => {
  test("requires runNow or retry", async () => {
    const response = await driverRoutes.request("/api/drivers/profile/runs", {
      method: "POST",
      headers: { "X-Game-Id": "fm-2023" },
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ state: "not-configured" });
  });

  test("requires an explicit game header", async () => {
    const response = await driverRoutes.request("/api/drivers/profile/runs?runNow=true", { method: "POST" });
    expect(response.status).toBe(400);
  });

  test.each(GAMES)("%s: runNow and retry report not-configured without a provider", async (gameId) => {
    const settingsPath = `${process.env.DATA_DIR ?? "./data"}/settings.json`;
    const original = existsSync(settingsPath) ? readFileSync(settingsPath, "utf8") : null;
    writeFileSync(settingsPath, "{}\n");
    try {
      for (const action of ["runNow=true", "retry=true"]) {
        const response = await driverRoutes.request(`/api/drivers/profile/runs?${action}`, {
          method: "POST",
          headers: { "X-Game-Id": gameId },
        });
        expect(response.ok).toBe(true);
        expect(await response.json()).toMatchObject({ state: "not-configured", run: null });
      }
    } finally {
      if (original === null) writeFileSync(settingsPath, "{}\n");
      else writeFileSync(settingsPath, original);
    }
  });
});
