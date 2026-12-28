import { expect, test } from "@playwright/test";
import { z } from "zod";
import { StintsResponseSchema } from "@raceiq/shared/racing/strategy/strategy-schemas";
import { IsolatedServer } from "@raceiq/e2e-support/server/isolated-server";
import { ingestNativeRun, type NativeLap } from "./native-source";

const measuredLap: NativeLap = { fuelUsed: 0.02, wear: [0.008, 0.01, 0.006, 0.004] };
const sessionList = z.array(z.object({ id: z.number().int() }));

test("session Debrief shows stint trends and compares two stints", async ({ page, playwright }, testInfo) => {
  const runtime = await IsolatedServer.start(testInfo.outputPath("test-data-session-stints"));
  const api = await playwright.request.newContext({ baseURL: runtime.apiURL });
  try {
    await ingestNativeRun({ carId: 642, laps: [measuredLap, measuredLap, measuredLap] }, runtime.udpPort);
    await ingestNativeRun({ carId: 642, firstLap: 4, timestampMs: 201_250, initialFuel: 0.9, initialWear: [0.02, 0.02, 0.02, 0.02], laps: [measuredLap, measuredLap] }, runtime.udpPort);
    const [session] = sessionList.parse(await (await api.get("/api/sessions?gameId=fm-2023")).json());
    await expect.poll(async () => {
      const response = await api.get(`/api/sessions/${session!.id}/stints`, { headers: { "X-Game-Id": "fm-2023" } });
      return StintsResponseSchema.parse(await response.json()).stints.map(({ completedLaps }) => completedLaps).sort();
    }).toEqual([2, 3]);

    await page.goto(`${runtime.baseURL}/fm23/sessions/${session!.id}/analyse/debrief`);
    const cards = page.getByRole("region", { name: "Persisted per-stint averages, evidence counts, and data quality" });
    await expect(cards.getByRole("article")).toHaveCount(2);
    await expect(cards).toContainText(/2[.,]00.*%\/lap/);
    await expect(page.getByTestId("stint-summary-chart")).toBeVisible();
    await cards.getByRole("checkbox").nth(0).check();
    await cards.getByRole("checkbox").nth(1).check();
    await expect(page.getByTestId("stint-comparison").getByRole("table")).toBeVisible();
  } finally {
    await api.dispose();
    await runtime.stop();
  }
});
