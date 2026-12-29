import { expect, test } from "bun:test";
import { ingestAccLaps } from "../e2e/acc-source";
import { ingestNativeRun, nativeRunFrames, writeSegmentedNativeCapture, type NativeLap } from "../e2e/native-source";
import { measuredLap, strategyApi, waitForCompletedLaps } from "../support/live-session";
import { waitForPublishedLaps, withStrategyServer } from "../support/server";

test("refuelling in several steps opens one stint, and a rebuild drops a restarted lap that crossed a refuel", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime);
  const lap: NativeLap = { fuelUsed: 0.02, wear: [0, 0, 0, 0] };
  await ingestNativeRun({ carId: 901, timestampMs: 1_000, initialFuel: 0.5, laps: [lap] }, runtime.udpPort);
  for (const [timestampMs, initialFuel] of [[61_500, 0.54], [62_000, 0.54], [62_500, 0.56], [62_800, 0.56]] as const) {
    await ingestNativeRun({ carId: 901, timestampMs, firstLap: 2, initialFuel, laps: [] }, runtime.udpPort);
  }
  await ingestNativeRun({ carId: 901, timestampMs: 63_000, firstLap: 2, initialFuel: 0.56, laps: [lap] }, runtime.udpPort);
  await ingestNativeRun({ carId: 901, timestampMs: 124_000, firstLap: 3, initialFuel: 0.54, laps: [{ ...lap, serviceBefore: { fuel: 0.62, wear: [0.1, 0.1, 0.1, 0.1] } }] }, runtime.udpPort);
  const refuelled = await api.newestSession(901);
  await waitForCompletedLaps(api, refuelled.id, 3);
  expect((await api.stints(refuelled.id)).map(({ boundary }) => boundary.reason)).toEqual(["refill", "refill", "session-start"]);

  await ingestNativeRun({ carId: 902, timestampMs: 300_000, initialFuel: 0.5, laps: [measuredLap] }, runtime.udpPort);
  const { id } = await api.newestSession(902);
  await waitForCompletedLaps(api, id, 1);
  await waitForPublishedLaps(runtime, id, 1);
  const abandoned = [...nativeRunFrames({ carId: 902, initialFuel: 0.5, laps: [measuredLap] })].slice(0, 4);
  for (const [index, frame] of abandoned.entries()) {
    frame.writeFloatLE(index < 2 ? 0.5 : 0.56, 276);
    frame.writeFloatLE(0, 280);
    frame.writeUInt16LE(1, 300);
  }
  const clean = [...nativeRunFrames({ carId: 902, timestampMs: 10_000, firstLap: 1, initialFuel: 0.5, laps: [measuredLap] })];
  await runtime.restart();
  await runtime.waitForStrategyBackfill();
  await writeSegmentedNativeCapture(runtime.dataDir, id, [abandoned, clean]);
  const rebuilt = await api.reprocess(id);
  expect(rebuilt.ok, rebuilt.text).toBe(true);
  expect(await api.completedLaps(id)).toBe(1);
  const stint = (await api.stints(id)).find(({ completedLaps }) => completedLaps === 1)!;
  expect(stint.fuel.value).toBeCloseTo(0.02, 4);
  expect(stint.fuel.eligibleLaps).toBe(1);
  for (const [wheel, value] of measuredLap.wear.entries()) expect(stint.tires[wheel]!.value).toBeCloseTo(value, 4);
  expect(stint.paceLaps).toBe(1);
  expect(stint.averageLapSeconds).toBeCloseTo(60, 4);
}), 60_000);

test("ACC fuel is measured in litres and its missing tyre wear stays unknown", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime, "acc");
  await ingestAccLaps(runtime.udpPort, 3);
  const { id } = await api.newestSession();
  await waitForCompletedLaps(api, id, 2);
  const stint = (await api.stints(id)).find(({ fuel }) => fuel.eligibleLaps >= 2)!;
  expect(stint.fuelUnit).toBe("L");
  expect(stint.fuel.unit).toBe("L/lap");
  expect(stint.fuel.value).toBeCloseTo(2.4, 4);
  expect(stint.tires.map(({ value }) => value)).toEqual([null, null, null, null]);
}), 60_000);
