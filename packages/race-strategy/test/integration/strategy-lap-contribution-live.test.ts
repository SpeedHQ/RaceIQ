import { createSocket } from "node:dgram";
import { expect, test } from "bun:test";
import { z } from "zod";
import { telemetryPace } from "@raceiq/e2e-support/server/telemetry-pace";
import { nativeRunFrames, primeNativeRun, type NativeRun } from "../e2e/native-source";
import { measuredLap, strategyApi, waitForCompletedLaps } from "../support/live-session";
import { waitForPublishedLaps, withStrategyServer } from "../support/server";

const run: NativeRun = { carId: 641, laps: [measuredLap, measuredLap, measuredLap] };
const LAST_FRAME_OF_LAP_2 = 479;
const LAP_CLOCK_OFFSET = 292;

async function ingestWithInvalidSecondLap(udpPort: number): Promise<void> {
  const socket = createSocket("udp4");
  const pace = telemetryPace(2);
  try {
    let index = 0;
    for (const packet of nativeRunFrames(run)) {
      if (index++ === LAST_FRAME_OF_LAP_2) packet.writeFloatLE(65, LAP_CLOCK_OFFSET);
      await new Promise<void>((accept, reject) => socket.send(packet, udpPort, "127.0.0.1", (error) => error ? reject(error) : accept()));
      await pace();
    }
  } finally { socket.close(); }
}

test("an invalid lap counts as completed and as fuel evidence but not as pace, and a rebuild keeps lap evidence and estimates", () => withStrategyServer(async (runtime) => {
  const api = strategyApi(runtime);
  const expectContribution = async (sessionId: number) => {
    const stint = (await api.stints(sessionId))[0]!;
    expect(stint.completedLaps).toBe(3);
    expect(stint.fuel.eligibleLaps).toBe(3);
    expect(stint.fuel.value).toBeCloseTo(0.02, 5);
    expect(stint.measuredFuelUsed).toBeGreaterThan(0);
    expect(stint.exclusions.some(({ reason, count }) => reason === "invalid-lap" && count > 0)).toBe(true);
    const [saved] = z.array(z.object({ is_valid: z.number(), invalid_reason: z.string(), payload: z.string() })).parse(await runtime.databaseStatement(
      "SELECT l.is_valid,l.invalid_reason,m.payload FROM laps l JOIN strategy_lap_metrics m ON m.lap_id=l.id WHERE l.session_id=? AND l.lap_number=2", [sessionId]));
    expect(saved?.is_valid).toBe(0);
    expect(saved?.invalid_reason).toContain("telemetry lap time mismatch");
    expect(JSON.parse(saved!.payload)).toMatchObject({ exclusionReason: "invalid-lap" });
  };
  await primeNativeRun(run, runtime.udpPort, runtime.apiURL);
  await ingestWithInvalidSecondLap(runtime.udpPort);
  const { id } = await api.newestSession(641);
  await waitForCompletedLaps(api, id, 3);
  await expectContribution(id);
  expect((await api.reprocess(id)).status).toBe(409);
  await expectContribution(id);

  const estimates = await api.estimates(id);
  expect(estimates.some(({ trigger }) => trigger === "lap-completed")).toBe(true);
  const order = estimates.map(({ sourceOrder }) => sourceOrder);
  expect(order).toEqual([...order].sort((a, b) => b.epochOrdinal - a.epochOrdinal || b.sequence - a.sequence));

  await waitForPublishedLaps(runtime, id, 3);
  await runtime.restart();
  const restarted = await api.estimates(id);
  expect(restarted).toEqual(expect.arrayContaining(estimates));
  const rebuilt = await api.reprocess(id);
  expect(rebuilt.ok, rebuilt.text).toBe(true);
  await expectContribution(id);
  expect(await api.estimates(id)).toEqual(restarted);
}), 60_000);
