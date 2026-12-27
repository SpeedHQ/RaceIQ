import { expect, test } from "bun:test";
import { ingestNativeRun, type NativeRun } from "../e2e/native-source";
import { measuredLap, strategyApi, waitForCompletedLaps } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

test("a new estimate at the same source time as a cleared one is kept in order, and neither returns after a restart", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime);
  await ingestNativeRun({ carId: 642, laps: [measuredLap, measuredLap] }, runtime.udpPort);
  const { id } = await api.newestSession(642);
  await waitForCompletedLaps(api, id, 2);
  const point: NativeRun = { carId: 642, firstLap: 3, timestampMs: 121_500, initialFuel: 0.86, initialWear: [0.95, 0.95, 0.95, 0.95], laps: [] };
  await ingestNativeRun(point, runtime.udpPort);
  await eventually(async () => (await api.estimates(id))[0]?.limitedBy, (limit) => expect(limit).toBe("tires"));
  const before = (await api.estimates(id))[0]!;
  await api.clearEstimates(id, before.driverKey);
  expect(await api.estimates(id)).toEqual([]);

  await ingestNativeRun({ ...point, initialFuel: 0, initialWear: [0.1, 0.1, 0.1, 0.1] }, runtime.udpPort);
  await eventually(async () => (await api.estimates(id))[0]?.limitedBy, (limit) => expect(limit).toBe("fuel"));
  const after = (await api.estimates(id))[0]!;
  expect(after.sourceCoordinate.milliseconds).toBe(before.sourceCoordinate.milliseconds);
  expect(after.sourceOrder.epochOrdinal).toBe(before.sourceOrder.epochOrdinal);
  expect(after.sourceOrder.sequence).toBeGreaterThan(before.sourceOrder.sequence);
  expect(after.sourceSnapshot.fuelRemaining).toBe(0);

  await api.clearEstimates(id, after.driverKey);
  await runtime.restart();
  expect(await api.estimates(id)).toEqual([]);
}), 60_000);
