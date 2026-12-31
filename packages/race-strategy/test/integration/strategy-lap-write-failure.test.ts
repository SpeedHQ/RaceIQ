import { expect, test } from "bun:test";
import { ingestAccLaps } from "../e2e/acc-source";
import { ingestNativeRun, type NativeRun } from "../e2e/native-source";
import { livePits, measuredLap, strategyApi, waitForCompletedLaps, withLiveMessages } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

const thirdLap: NativeRun = { carId: 642, firstLap: 3, timestampMs: 121_250, initialFuel: 0.86, initialWear: [0.116, 0.12, 0.112, 0.108], laps: [measuredLap] };

test("a lap or source that cannot be stored never blocks the next session, even when its own session is deleted", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime);
  await ingestNativeRun({ carId: 642, laps: [measuredLap, measuredLap] }, runtime.udpPort);
  const unsavedLap = await api.newestSession(642);
  await waitForCompletedLaps(api, unsavedLap.id, 2);
  await runtime.setPersistenceFailure(true, "laps");
  await ingestNativeRun(thirdLap, runtime.udpPort);
  expect(await api.completedLaps(unsavedLap.id)).toBe(2);
  await runtime.setPersistenceFailure(false);
  await ingestNativeRun({ carId: 639, timestampMs: 200_000, laps: [measuredLap, measuredLap] }, runtime.udpPort);
  const next = await api.newestSession(639);
  await waitForCompletedLaps(api, next.id, 2);
  expect(await api.completedLaps(unsavedLap.id)).toBe(2);

  await runtime.setPersistenceFailure(true, "strategy_source_admissions");
  await ingestNativeRun({ ...thirdLap, carId: 639, timestampMs: 320_250 }, runtime.udpPort);
  await ingestNativeRun({ carId: 641, timestampMs: 400_000, laps: [] }, runtime.udpPort);
  const last = await api.newestSession(641);
  // Closing the recording may briefly refuse the deletion.
  await eventually(() => api.send("/api/sessions/bulk-delete", { method: "POST", json: { ids: [next.id] } }), ({ ok, text }) => expect(ok, text).toBe(true));
  await runtime.setPersistenceFailure(false);
  await ingestNativeRun({ carId: 641, timestampMs: 400_250, laps: [measuredLap] }, runtime.udpPort);
  await waitForCompletedLaps(api, last.id, 1);
  expect((await api.send(`/api/sessions/${next.id}/stints`)).status).toBe(404);
}), 60_000);

test("an ACC lap that cannot be saved reports degraded strategy and counts no lap", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime, "acc");
  await withLiveMessages(runtime.apiURL, async (messages) => {
    await runtime.setPersistenceFailure(true, "laps");
    await ingestAccLaps(runtime.udpPort, 3);
    await eventually(() => livePits(messages).some(({ strategy }) => strategy?.persistence === "error"), (reported) => expect(reported).toBe(true));
    expect(await api.completedLaps((await api.newestSession()).id)).toBe(0);
    await runtime.setPersistenceFailure(false);
  });
}), 60_000);
