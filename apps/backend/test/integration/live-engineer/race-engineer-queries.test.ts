import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFile, rm } from "node:fs/promises";
import { attributeSessionToSelf } from "@raceiq/backend-core/test-support/self-attribution";
import { dirname, resolve } from "node:path";
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@raceiq/db";
import { laps, sessions } from "@raceiq/db/schema";
import { answerEngineerQuery, readEngineerBrief, readEngineerLapInfo, type EngineerLapInfo, type EngineerLiveTool, type EngineerPlan, type EngineerQueryContext } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { sectionTimesFromTrace } from "@raceiq/backend-core/live-strategy/segment-lap-history";
import { resolveLapSegments } from "@raceiq/backend-core/lap-analysis/insights";
import { registerTrackSegmentsResolver } from "@raceiq/backend-core/live-strategy/segment-tracker";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { parsePacket, resetParserState, subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { DirectSessionRecorderAdapter } from "@raceiq/backend-core/session-capture/direct-recorder";
import { LiveTelemetryPipeline, stopMaintenanceTasks, type LiveEngineerSession } from "@raceiq/backend-core/telemetry/live-pipeline";
import { NO_LAP_SNAPSHOTS, RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { resolveTrackSegments } from "@raceiq/tracks-catalogue/server";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../../src/games/init";
import { createEngineerQueryPort, engineerCurrentLap } from "../../../src/runtime/race-engineer-queries";
import { queryAllTimeBestLap } from "../../../src/worker-pool/jobs/engineer-lap-runner";
import { engineerAllTimeBestWorkerJob, engineerDynamicsWorkerJob, engineerTraceWorkerJob } from "../../../src/worker-pool/jobs/engineer-lap";
import { fixtureFrames } from "../../benchmarks/live-lossless-release.bench";
import { startLiveWorkerHarness } from "../../support/runtime/live-worker-harness";

registerDriverProfileLapNotifier(() => {});
registerTrackSegmentsResolver(async (gameId, trackIdentity) => (await resolveTrackSegments(trackIdentity, gameId)).segments);
afterAll(() => registerTrackSegmentsResolver(async (gameId, trackIdentity) => resolveLapSegments(gameId, trackIdentity)));

const FIXTURE = resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions/f1-2025-2026-04-22T11-42-43-029Z.bin.gz");
const DISCUSSED = { lastDiscussedCarId: null };

let live: LiveEngineerSession;
let info: EngineerLapInfo;
let packet: TelemetryPacket;
let fastestMps = 0;
let sessionIds: number[] = [];
const recorder = new DirectSessionRecorderAdapter("others");
const pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), new NullWsAdapter(), {
  recorder, bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true,
});

const current = (): LiveEngineerSession => ({ ...live, packetReceivedAtMs: Date.now() });
const calls = {
  engineerBrief: async (plan: EngineerPlan | null) => readEngineerBrief(current(), plan),
  engineerQuery: async (tool: EngineerLiveTool, args: unknown, context: EngineerQueryContext) => answerEngineerQuery(current(), tool, args as never, context),
  engineerLapInfo: async () => info,
};
const port = createEngineerQueryPort(() => calls);

/** Records an F1 race until it is well into the lap after two measured ones. */
beforeAll(async () => {
  initServerGameAdapters();
  runWorkerJobsInline([engineerTraceWorkerJob, engineerDynamicsWorkerJob, engineerAllTimeBestWorkerJob]);
  resetParserState("f1-2025");
  const known = new Set((await db.select({ id: sessions.id }).from(sessions).all()).map(({ id }) => id));
  const unsubscribe = subscribeParserSource((input) => pipeline.captureParserSource(input));
  try {
    for (const [index, input] of fixtureFrames(await readFile(FIXTURE), "f1-2025", 1_000_000).entries()) {
      const bytes = Buffer.from(input.bytes);
      const parsed = parsePacket(bytes, input.timestampMs);
      if ((index & 127) === 127) await recorder.drainWrites();
      if (!parsed) continue;
      await pipeline.processPacket(parsed, bytes, input.timestampMs);
      if (packet && packet.LapNumber !== parsed.LapNumber) fastestMps = packet.Speed;
      fastestMps = Math.max(fastestMps, parsed.Speed);
      packet = parsed;
      if (pipeline.sessionHistory.sections.laps.length >= 2 && pipeline.sessionLaps.length >= 2 && parsed.CurrentLap > 20) break;
    }
    await recorder.drainWrites();
  } finally {
    unsubscribe();
  }
  live = pipeline.engineerSession!;
  info = readEngineerLapInfo(current())!;
  sessionIds = (await db.select({ id: sessions.id }).from(sessions).all()).map(({ id }) => id).filter((id) => !known.has(id));
}, 180_000);

afterAll(async () => {
  runWorkerJobsInline(null);
  stopMaintenanceTasks();
  await pipeline.finalizeCurrentSession();
  if (sessionIds.length === 0) return;
  const manifests = (await db.select({ manifest: sessions.captureManifestFile }).from(sessions).where(inArray(sessions.id, sessionIds)).all()).flatMap(({ manifest }) => manifest ?? []);
  await db.delete(laps).where(inArray(laps.sessionId, sessionIds)).run();
  await db.delete(sessions).where(inArray(sessions.id, sessionIds)).run();
  await Promise.all(manifests.map((manifest) => rm(dirname(manifest), { recursive: true, force: true })));
});

const savedRows = () => db.select().from(laps).where(eq(laps.sessionId, info.sessionId)).orderBy(asc(laps.id)).all();

test("the session log takes the lap the brief shows, also after a restart", async () => {
  const restarted = { engineerLapInfo: async () => ({ ...info, lapNumberOffset: 3 }) };
  expect(await engineerCurrentLap(restarted)).toBe((await port.brief())!.status.lap);
  expect(await engineerCurrentLap({ engineerLapInfo: async () => null })).toBeNull();
});

test("the brief and gaps match the raw grid of the newest frame", async () => {
  const { grid } = packet.f1!;
  const player = grid.find(({ isPlayer }) => isPlayer)!;
  const isLeading = player.position === 1;
  const rival = grid.find(({ position }) => position === player.position + (isLeading ? 1 : -1))!;
  const brief = await port.brief();
  expect(brief!.status).toMatchObject({ position: player.position, lap: packet.LapNumber });
  expect(brief!.sections.length).toBeGreaterThan(0);
  const gap = await port.query("get_gaps", { target: isLeading ? "behind" : "next" }, DISCUSSED);
  if (gap.status !== "ok") throw new Error(JSON.stringify(gap));
  expect(gap.data.position).toBe(rival.position);
  expect(gap.data.gapS).toBeCloseTo((isLeading ? rival : player).gapToCarAhead, 9);
});

test("a failed database read does not look like a lost session", async () => {
  const unreadable = { ...calls, engineerLapInfo: async () => ({ ...info, sessionId: {} as never }) };
  const failing = createEngineerQueryPort(() => unreadable, () => Promise.reject(new Error("database is locked")));
  expect(await failing.brief()).not.toBeNull();
  expect((await failing.query("get_fuel_strategy", {}, DISCUSSED)).status).toBeDefined();
  expect(await failing.query("get_session_history", { kind: "laps" }, DISCUSSED)).toMatchObject({ status: "unavailable", reason: "The recorded laps could not be read." });

  const lost = createEngineerQueryPort(() => ({ ...calls, engineerLapInfo: () => Promise.reject(new Error("worker exited")) }));
  await expect(lost.query("get_session_history", { kind: "laps" }, DISCUSSED)).rejects.toThrow("worker exited");
});

test("lap history lists the saved laps and the unfinished one", async () => {
  const result = await port.query("get_session_history", { kind: "laps" }, DISCUSSED);
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  const saved = await savedRows();
  expect(result.data.rows.map(({ lap, lapId, timeS }) => [lap, lapId, timeS])).toEqual([
    ...saved.map(({ lapNumber, id, lapTime }) => [lapNumber, id, lapTime]), [packet.LapNumber, null, packet.CurrentLap],
  ]);
  expect(result.data.rows.at(-1)!.stillDriving).toBe(true);
  expect((await port.query("get_session_history", { kind: "laps", target: "leader" }, DISCUSSED)).status).toBe("unavailable");
});

test("the unfinished lap can be traced while it is recorded", async () => {
  const result = await port.query("get_lap_trace", { lap: "current", channels: ["motion.speed"] }, DISCUSSED);
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  expect(result.data).toMatchObject({ lap: packet.LapNumber, lapId: null, complete: false });
  expect(result.data.channels[0]!.max).toBeGreaterThan(0);
  expect(result.data.channels[0]!.max).toBeLessThanOrEqual(fastestMps + 1e-6);
  expect(await port.query("get_lap_trace", { lap: 999, channels: ["motion.speed"] }, DISCUSSED)).toMatchObject({ status: "unavailable" });
});

test("the stored best lap gives the section times the live tracker measured", async () => {
  const { sections, reference } = live.history;
  const sessionBest = sections.sessionBest!;
  const segments = sections.sections.flatMap(({ segment }) => segment ?? []);
  const trackLengthM = reference.getTrackLength();
  await pipeline.finalizeCurrentSession();
  await attributeSessionToSelf(info.sessionId);
  const best = (await queryAllTimeBestLap({ gameId: info.gameId, carId: info.carId, trackId: info.trackId, trackLengthM: info.trackLengthM }))!;
  expect(best.lapTimeS).toBe(sessionBest.lapTimeS);
  expect(segments.length).toBeGreaterThan(0);
  sectionTimesFromTrace(best.trace, segments, trackLengthM).forEach((time, index) => {
    expect(Math.abs(time! - sessionBest.segmentTimes[index]!)).toBeLessThan(0.05);
  });
});

test("a lap number repeated after a restart means the newest lap", async () => {
  info = { ...info, snapshots: NO_LAP_SNAPSHOTS };
  const complete = (await savedRows()).filter(({ isValid }) => isValid);
  const [older, newer] = [complete.at(-2)!, complete.at(-1)!];
  await db.update(laps).set({ lapNumber: older.lapNumber }).where(eq(laps.id, newer.id)).run();
  const trace = await port.query("get_lap_trace", { lap: older.lapNumber, channels: ["motion.speed"] }, DISCUSSED);
  expect(trace).toMatchObject({ status: "ok", data: { lapId: newer.id } });
});

test("dynamics cover the valid laps", async () => {
  const valid = (await savedRows()).filter(({ isValid }) => isValid);
  const recent = await port.query("get_car_dynamics", { laps: "recent" }, DISCUSSED);
  if (recent.status !== "ok") throw new Error(JSON.stringify(recent));
  for (const { lapsMeasured } of recent.data.corners) expect(lapsMeasured).toBeLessThanOrEqual(Math.min(5, valid.length));
  expect((await port.query("get_car_dynamics", { laps: "current" }, DISCUSSED)).status).toBe("unavailable");
});

test("right after a restart the last lap of the earlier run is not the last lap", async () => {
  const newest = Math.max(...(await savedRows()).map(({ lapNumber }) => lapNumber));
  const unsaved = { ...NO_LAP_SNAPSHOTS, closed: { lapNumber: newest - 1 } } as unknown as EngineerLapInfo["snapshots"];
  for (const snapshots of [NO_LAP_SNAPSHOTS, unsaved]) {
    const restarted = createEngineerQueryPort(() => ({ ...calls, engineerLapInfo: async () => ({ ...info, snapshots, lapNumberOffset: newest }) }));
    expect(await restarted.query("get_car_dynamics", { laps: "last" }, DISCUSSED)).toMatchObject({ status: "unavailable", reason: "No lap has been completed yet." });
  }
});

test("questions reach the live worker's own session and end with it", async () => {
  const harness = await startLiveWorkerHarness("ac-evo");
  const workerPort = createEngineerQueryPort();
  try {
    expect(await workerPort.brief()).toBeNull();
    const host = harness.createHost(new URL("../../support/runtime/live-worker-replay-entry.ts", import.meta.url), { stride: 5, to: 6_000 });
    host.setGames(["ac-evo"]);
    host.launch();
    await harness.until(async () => await workerPort.brief() !== null);
    const brief = (await workerPort.brief())!;
    const [gaps, speed, history] = await Promise.all([
      workerPort.query("get_gaps", { target: "next" }, DISCUSSED),
      workerPort.query("get_session_data", { channels: ["motion.speed"] }, DISCUSSED),
      workerPort.query("get_session_history", { kind: "laps" }, DISCUSSED),
    ]);
    expect(brief.ahead).toBeNull();
    expect(gaps).toMatchObject({ status: "unavailable" });
    expect(speed).toMatchObject({ status: "ok", data: { values: [{ name: "motion.speed", state: "ok" }] } });
    expect(history).toMatchObject({ status: "ok", data: { kind: "laps" } });
    await harness.stopHosts();
    expect(await workerPort.brief()).toBeNull();
  } finally {
    await harness.stopHosts();
    harness.close();
  }
}, 60_000);
