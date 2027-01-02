import { afterAll, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter, CapturingWsAdapter, NullSessionRecorderAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { answerEngineerQuery, readEngineerBrief } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { registerTrackSegmentsResolver } from "@raceiq/backend-core/live-strategy/segment-tracker";
import { resolveLapSegments } from "@raceiq/backend-core/lap-analysis/insights";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { readRecordedTelemetry } from "@raceiq/game-servers/replay-packets";
import { initServerGameAdapters } from "../../../src/games/init";

initGameAdapters();
initServerGameAdapters();
registerTrackSegmentsResolver(async () => [
  { type: "corner", name: "One", number: 1, startFrac: 0.1, endFrac: 0.3 },
  { type: "straight", name: "Main straight", startFrac: 0.3, endFrac: 0.7 },
  { type: "corner", name: "Two", number: 2, startFrac: 0.7, endFrac: 0.9 },
]);
afterAll(() => {
  registerTrackSegmentsResolver(async (gameId, trackIdentity) => resolveLapSegments(gameId, trackIdentity));
  stopMaintenanceTasks();
});

const FIXTURE = "packages/test-fixtures/artifacts/sessions/ac-evo-2026-04-15T17-12-25-825Z.bin.gz";
/** Recorded on a track whose sectors are known, which section times need. */
const KNOWN_TRACK_FIXTURE = "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz";
const LAP_S = 40;
const RADIUS_M = 380;
const STEP_S = 0.1;
const CONTEXT = { lastDiscussedCarId: null, plan: null, allTimeBest: null };

const placeAt = (laps: number) => ({ x: RADIUS_M * Math.cos(laps * 2 * Math.PI), z: RADIUS_M * Math.sin(laps * 2 * Math.PI) });

/** The car ahead starts 3 s up the road and loses 0.3 s a lap; the car behind stays 5 s back. */
async function race(laps: number, sessionType = "race", fixture = FIXTURE, clockStepAtS = Infinity) {
  const template = readRecordedTelemetry("ac-evo", fixture).packets.find((packet) => packet.acc?.acEvo != null);
  if (!template) throw new Error("The recording has no AC Evo packet");
  const pipeline = new LiveTelemetryPipeline(new CapturingDbAdapter(), new CapturingWsAdapter(), {
    bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, recorder: new NullSessionRecorderAdapter(),
  });
  for (let step = 0; step * STEP_S < laps * LAP_S; step++) {
    const elapsed = step * STEP_S;
    const driven = elapsed / LAP_S;
    const cars = [driven, driven + 3 / LAP_S - (0.3 * driven) / LAP_S, driven - 5 / LAP_S].map(placeAt);
    const packet = structuredClone(template);
    const lap = Math.floor(driven + 1e-9);
    Object.assign(packet, {
      IsRaceOn: 1, LapNumber: lap + 1, CurrentLap: elapsed - lap * LAP_S, LastLap: lap > 0 ? LAP_S : 0, CurrentRaceTime: elapsed,
      TimestampMS: 1_000_000 + Math.round(elapsed * 1000) - (elapsed >= clockStepAtS ? 200 : 0), DistanceTraveled: driven * 2 * Math.PI * RADIUS_M, Speed: (2 * Math.PI * RADIUS_M) / LAP_S,
      PositionX: cars[0]!.x, PositionZ: cars[0]!.z, RacePosition: 6,
    });
    Object.assign(packet.acc!, { isValidLap: true, pitStatus: "out", flagStatus: "none" });
    Object.assign(packet.acc!.acEvo!, {
      sessionType, normalizedCarPosition: driven - lap, playerCarIndex: 10, competitorCarIndexes: [10, 11, 12], competitorCarNumbers: ["1", "2", "3"],
      carPositionX: cars.map(({ x }) => x), carPositionY: [0, 0, 0], carPositionZ: cars.map(({ z }) => z),
    });
    await pipeline.processPacket(packet);
  }
  return pipeline;
}

test("AC Evo answers gap and catch questions from the cars' places on track", async () => {
  const pipeline = await race(6.5);
  const ask = (target: string, lastDiscussedCarId: string | null = null) => answerEngineerQuery(pipeline.engineerSession, "get_gaps", { target }, { ...CONTEXT, lastDiscussedCarId });

  const ahead = ask("next");
  if (ahead.status !== "ok") throw new Error(JSON.stringify(ahead));
  expect(ahead.data).toMatchObject({ carId: "11", relation: "ahead", name: null, position: null });
  expect(ahead.data.gapS).toBeCloseTo(1.05, 0);
  expect(ahead.data.catch).toMatchObject({ state: "estimate", laps: 4 });
  expect(ahead.data.catch!.gainSPerLap).toBeCloseTo(0.3, 1);
  expect(ahead.limitations.join(" ")).toContain("may be a lap ahead or behind");

  const behind = ask("behind");
  if (behind.status !== "ok") throw new Error(JSON.stringify(behind));
  expect(behind.data).toMatchObject({ carId: "12", relation: "behind" });
  expect(behind.data.gapS).toBeCloseTo(5, 0);

  expect(ask("last-discussed", "12")).toMatchObject({ status: "ok", data: { carId: "12", relation: "behind" } });
  expect(ask("last-discussed", "99").status).toBe("unavailable");
  expect(ask("P1").status).toBe("unavailable");
  expect(ask("leader").status).toBe("unavailable");

  expect(readEngineerBrief(pipeline.engineerSession, null)).toMatchObject({ status: { position: 6 }, ahead: { carId: "11" }, behind: { carId: "12" } });
}, 60_000);

test("a small correction of the computer clock keeps the rivals' lap times", async () => {
  const pipeline = await race(3.3, "race", FIXTURE, 3.1 * LAP_S);
  const rivals = answerEngineerQuery(pipeline.engineerSession, "get_rivals", {}, CONTEXT);
  if (rivals.status !== "ok") throw new Error(JSON.stringify(rivals));
  expect(rivals.data.cars.map(({ number, lastLapS }) => ({ number, timed: lastLapS !== null }))).toEqual([{ number: "2", timed: true }, { number: "3", timed: true }]);
}, 60_000);

test("outside a race AC Evo compares best laps instead of a track gap", async () => {
  const pipeline = await race(3.5, "hot_stint");
  const result = answerEngineerQuery(pipeline.engineerSession, "get_gaps", { target: "next" }, CONTEXT);
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  expect(result.data.gapS).toBeNull();
  expect(Math.abs(result.data.bestLapDeltaS! - 0.3)).toBeLessThan(0.15);
}, 60_000);

test("AC Evo compares corners with a rival from the cars' places on track", async () => {
  const pipeline = await race(6.5, "race", KNOWN_TRACK_FIXTURE);
  const compared = answerEngineerQuery(pipeline.engineerSession, "compare_section", { target: "next", lap: "last" }, CONTEXT);
  if (compared.status !== "ok") throw new Error(JSON.stringify(compared));
  expect(compared.data.rivalLapS).toBeCloseTo(LAP_S + 0.3, 1);
  expect(compared.data.sections).toHaveLength(3);
  for (const { lossS, playerS } of compared.data.sections) expect(lossS).toBeCloseTo(-0.3 * (playerS / LAP_S), 1);
  expect(compared.limitations.join(" ")).toContain("Timed from car positions");
}, 60_000);
