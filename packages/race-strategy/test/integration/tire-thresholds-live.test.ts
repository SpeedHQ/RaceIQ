import { expect, test } from "bun:test";
import { ingestF1Laps } from "@raceiq/e2e-support/server/f1-laps";
import { ingestNativeRun } from "../e2e/native-source";
import { livePits, strategyApi, withLiveMessages } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

test("tire limits survive a restart, refuse invalid values and change the live projection at once, per compound", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime);
  const save = (tireThresholdOverrides: unknown) => api.send("/api/settings", { method: "PUT", json: { tireThresholdOverrides } });
  const saved = async () => (await api.read("/api/settings") as { tireThresholdOverrides: unknown }).tireThresholdOverrides;
  const f1 = { soft: { cliffPct: 55, deadPct: 15 } };
  const overrides = { "fm-2023": { default: { cliffPct: 80, deadPct: 0 } }, "f1-2025": f1 };
  expect((await save(overrides)).ok).toBe(true);
  await runtime.restart();
  expect(await saved()).toEqual(overrides);
  for (const invalid of [{ cliffPct: 40, deadPct: 40 }, { cliffPct: 101, deadPct: 20 }, { cliffPct: 40, deadPct: -1 }, { cliffPct: 40, deadPct: null }]) {
    expect((await save({ "fm-2023": { default: invalid } })).status).toBe(400);
  }
  expect((await save({ unknown: { default: { cliffPct: 50, deadPct: 20 } } })).status).toBe(400);
  expect(await saved()).toEqual(overrides);

  await withLiveMessages(runtime.apiURL, async (messages) => {
    const latest = () => livePits(messages).at(-1);
    const expectHealthBetweenLimits = (health: number) => eventually(() => latest()?.tireEstimates, (estimates) =>
      expect((estimates!.toDead[0]! - estimates!.toCliff[0]!) * estimates!.wearPerLap[0]).toBeCloseTo(health, 2));
    const expectLimits = (cliffPct: number, deadPct: number) => eventually(() => latest()?.tireThresholds?.[0], (limits) => expect(limits).toEqual({ cliffPct, deadPct }));
    const lap = { fuelUsed: 0.02, wear: [0.01, 0.01, 0.01, 0.01] as [number, number, number, number] };
    const sixthLap = { carId: 642, firstLap: 6, initialFuel: 0.8, initialWear: [0.15, 0.15, 0.15, 0.15] as [number, number, number, number], laps: [] };

    await ingestNativeRun({ carId: 642, laps: [lap, lap, lap, lap, lap] }, runtime.udpPort);
    await expectLimits(80, 0);
    await expectHealthBetweenLimits(0.8);
    const { id } = await api.newestSession(642);
    await eventually(async () => (await api.estimates(id)).find(({ limitedBy }) => limitedBy === "tires")?.tyreChangeSuggestion, (suggestion) => expect(suggestion).toBe("consider-change"));

    expect((await save({ ...overrides, "fm-2023": { default: { cliffPct: 70, deadPct: 10 } } })).ok).toBe(true);
    await ingestNativeRun({ ...sixthLap, timestampMs: 301_250 }, runtime.udpPort);
    await expectLimits(70, 10);
    await expectHealthBetweenLimits(0.6);

    expect((await save({ "f1-2025": f1 })).ok).toBe(true);
    await ingestNativeRun({ ...sixthLap, timestampMs: 301_500 }, runtime.udpPort);
    await expectLimits(40, 20);
    expect(await saved()).toEqual({ "f1-2025": f1 });

    expect((await save({ "f1-2025": { ...f1, medium: { cliffPct: 45, deadPct: 0 } } })).ok).toBe(true);
    await ingestF1Laps(runtime.udpPort, 4, 480n, 0.8, 3);
    await expectLimits(45, 0);
    expect(livePits(messages).some(({ tireThresholds }) => tireThresholds?.[0]?.cliffPct === 55 && tireThresholds[0].deadPct === 15)).toBe(true);
  });
}), 60_000);
