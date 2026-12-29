import { createSocket } from "node:dgram";
import { expect, test } from "bun:test";
import { telemetryPace } from "@raceiq/e2e-support/server/telemetry-pace";
import { ingestNativeRun, NATIVE_BYTES_WITHOUT_TRACK, nativeRunFrames, primeNativeRun, type NativeRun } from "../e2e/native-source";
import { measuredLap, strategyApi, waitForCompletedLaps } from "../support/live-session";
import { eventually, withStrategyServer } from "../support/server";

test("laps recorded without a track never seed history, laps on a known track do", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime);
  const ingestUnknownTrack = async (run: NativeRun) => {
    await primeNativeRun(run, runtime.udpPort, runtime.apiURL, NATIVE_BYTES_WITHOUT_TRACK);
    const socket = createSocket("udp4");
    const pace = telemetryPace(2);
    try {
      for (const packet of nativeRunFrames(run)) {
        await new Promise<void>((accept, reject) => socket.send(packet.subarray(0, NATIVE_BYTES_WITHOUT_TRACK), runtime.udpPort, "127.0.0.1", (error) => error ? reject(error) : accept()));
        await pace();
      }
    } finally { socket.close(); }
  };
  const ingestKnownTrack = async (run: NativeRun) => {
    await primeNativeRun(run, runtime.udpPort, runtime.apiURL);
    await ingestNativeRun(run, runtime.udpPort);
  };
  const newSessionAfter = async (previousId: number) => {
    await eventually(async () => (await api.newestSession(642)).id, (id) => expect(id).toBeGreaterThan(previousId));
    return (await api.newestSession(642)).id;
  };
  const activeBaseline = async (sessionId: number) => {
    await eventually(() => api.stints(sessionId), (stints) => expect(stints.some(({ status }) => status === "active")).toBe(true));
    return api.baseline(sessionId, (await api.stints(sessionId)).find(({ status }) => status === "active")!.id);
  };

  await ingestUnknownTrack({ carId: 642, laps: [measuredLap, measuredLap, measuredLap] });
  const unknownSource = (await api.newestSession(642)).id;
  await waitForCompletedLaps(api, unknownSource, 3);
  await ingestUnknownTrack({ carId: 639, timestampMs: 200_000, laps: [measuredLap] });
  await primeNativeRun({ carId: 642, timestampMs: 300_000, laps: [] }, runtime.udpPort, runtime.apiURL, NATIVE_BYTES_WITHOUT_TRACK);
  const unknownTarget = await newSessionAfter(unknownSource);
  const unknown = await activeBaseline(unknownTarget);
  expect(unknown.fuel.value).toBeNull();
  expect(unknown.evidence).toEqual([]);

  await ingestKnownTrack({ carId: 642, timestampMs: 400_000, laps: [measuredLap, measuredLap, measuredLap] });
  const knownSource = await newSessionAfter(unknownTarget);
  await waitForCompletedLaps(api, knownSource, 3);
  await ingestKnownTrack({ carId: 639, timestampMs: 600_000, laps: [measuredLap] });
  await primeNativeRun({ carId: 642, timestampMs: 700_000, laps: [] }, runtime.udpPort, runtime.apiURL);
  const known = await activeBaseline(await newSessionAfter(knownSource));
  expect(known.fuel.value).toBeCloseTo(0.02, 5);
  expect(known.evidence.filter(({ metric }) => metric === "fuel").map(({ sessionId }) => sessionId)).toEqual([knownSource]);
  expect(known.evidence.some(({ sessionId }) => sessionId === unknownSource)).toBe(false);
}), 60_000);
