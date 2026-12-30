import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { inArray } from "drizzle-orm";
import { registerDriverProfileLapNotifier } from "@raceiq/backend-core/driver-profile/lap-notifier";
import { parsePacket, resetParserState, subscribeParserSource } from "@raceiq/backend-core/games/packet-dispatch";
import { answerEngineerQuery, readEngineerBrief, readEngineerLapInfo } from "@raceiq/backend-core/live-strategy/engineer-queries";
import { resolveLapSegments } from "@raceiq/backend-core/lap-analysis/insights";
import { registerTrackSegmentsResolver } from "@raceiq/backend-core/live-strategy/segment-tracker";
import { DirectSessionRecorderAdapter } from "@raceiq/backend-core/session-capture/direct-recorder";
import { LiveTelemetryPipeline, stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { RealDbAdapter } from "@raceiq/backend-core/telemetry/pipeline-ports";
import { F1_HEADER_SIZE, F1_PACKET_IDS } from "@raceiq/capture-formats/f1-2025/f1-wire";
import { db } from "@raceiq/db";
import { laps as lapTable, sessions } from "@raceiq/db/schema";
import { NullWsAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { GameId } from "@raceiq/shared/games/ids";
import type { EngineerToolArgs, EngineerToolData, EngineerToolName, EngineerToolResult } from "@raceiq/shared/racing/live/engineer-questions";
import { readUdpDump } from "@raceiq/test-support/recordings/udp";
import { resolveTrackSegments } from "@raceiq/tracks-catalogue/server";
import { runWorkerJobsInline } from "@raceiq/worker-pool/client";
import { initServerGameAdapters } from "../../../src/games/init";
import { createEngineerQueryPort } from "../../../src/runtime/race-engineer-queries";
import { engineerAllTimeBestWorkerJob, engineerDynamicsWorkerJob, engineerTraceWorkerJob } from "../../../src/worker-pool/jobs/engineer-lap";
import { F1Recording, type RawFrame } from "../../support/f1-recording";

// Every expected number is read from the game's own bytes, so an error in RaceIQ's parser cannot hide itself.
const recordingPath = (name: string) => resolve(import.meta.dir, "../../../../../packages/test-fixtures/artifacts/sessions", name);
const DRIVE_TIMEOUT_MS = 180_000;
// Datagrams of a Forza race: the green light, and a moment later in the first lap.
const FORZA_RACE_START = 8_127;
const FORZA_FRAME = 9_500;

/** Runs a recording through the live pipeline, up to the moment a question is asked. */
class RecordedSession {
  private readonly recorder = new DirectSessionRecorderAdapter("others");
  private readonly pipeline = new LiveTelemetryPipeline(new RealDbAdapter({ notifyDriverProfile: false }), new NullWsAdapter(), {
    recorder: this.recorder, bypassPacketRateFilter: true, skipHistorySeeding: true, skipDevState: true, engineerEnabled: true,
  });
  private next: number;

  private readonly port = createEngineerQueryPort(() => ({
    engineerBrief: async (plan) => readEngineerBrief(this.live(), plan),
    engineerQuery: async (tool, args, context) => answerEngineerQuery(this.live(), tool, args as never, context),
    engineerLapInfo: async () => readEngineerLapInfo(this.live()),
  }), async () => null);

  constructor(gameId: GameId, private readonly datagrams: readonly Buffer[], start = 0) {
    this.next = start;
    resetParserState(gameId);
  }

  private live() {
    return { ...this.pipeline.engineerSession!, packetReceivedAtMs: Date.now() };
  }

  async driveTo(lastDatagram: number): Promise<void> {
    const unsubscribe = subscribeParserSource((input) => this.pipeline.captureParserSource(input));
    try {
      for (; this.next <= lastDatagram; this.next++) {
        const bytes = Buffer.from(this.datagrams[this.next]!);
        const parsed = parsePacket(bytes);
        if ((this.next & 127) === 127) await this.recorder.drainWrites();
        if (parsed) await this.pipeline.processPacket(parsed, bytes);
      }
      await this.recorder.drainWrites();
    } finally {
      unsubscribe();
    }
  }

  ask<Name extends EngineerToolName>(tool: Name, args: EngineerToolArgs[Name]): Promise<EngineerToolResult<EngineerToolData[Name]>> {
    return this.port.query(tool, args, { lastDiscussedCarId: null });
  }

  async data<Name extends EngineerToolName>(tool: Name, args: EngineerToolArgs[Name]): Promise<EngineerToolData[Name]> {
    const result = await this.ask(tool, args);
    if (result.status !== "ok") throw new Error(`Expected data, got ${JSON.stringify(result)}`);
    return result.data;
  }

  async sections(): Promise<string[]> {
    return (await this.port.brief())!.sections;
  }

  finish(): Promise<unknown> {
    return this.pipeline.finalizeCurrentSession();
  }
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const lapStart = (lap: number) => race.find((data) => data.lap === lap);

let race: F1Recording;
let raceUid: bigint;
let engineer: RecordedSession;
let knownSessions: Set<number>;

beforeAll(async () => {
  initServerGameAdapters();
  registerDriverProfileLapNotifier(() => {});
  registerTrackSegmentsResolver(async (gameId, trackIdentity) => (await resolveTrackSegments(trackIdentity, gameId)).segments);
  runWorkerJobsInline([engineerTraceWorkerJob, engineerDynamicsWorkerJob, engineerAllTimeBestWorkerJob]);
  knownSessions = new Set((await db.select({ id: sessions.id }).from(sessions).all()).map(({ id }) => id));
  race = new F1Recording(recordingPath("f1-2025-2026-04-22T11-42-43-029Z.bin.gz"));
  raceUid = race.frames[0]!.sessionUid;
  engineer = new RecordedSession("f1-2025", race.datagrams);
}, DRIVE_TIMEOUT_MS);

afterAll(async () => {
  await engineer.finish();
  runWorkerJobsInline(null);
  stopMaintenanceTasks();
  registerTrackSegmentsResolver(async (gameId, trackIdentity) => resolveLapSegments(gameId, trackIdentity));
  const added = (await db.select({ id: sessions.id, manifest: sessions.captureManifestFile }).from(sessions).all()).filter(({ id }) => !knownSessions.has(id));
  if (added.length === 0) return;
  const ids = added.map(({ id }) => id);
  await db.delete(lapTable).where(inArray(lapTable.sessionId, ids)).run();
  await db.delete(sessions).where(inArray(sessions.id, ids)).run();
  await Promise.all(added.flatMap(({ manifest }) => manifest ? [rm(dirname(manifest), { recursive: true, force: true })] : []));
});

test("one lap is not enough to compare, and a lap that just began says so while the last one can be read", async () => {
  await engineer.driveTo(race.range(race.find((data) => data.lap === 1 && data.currentLapS >= 40))[1]);
  expect(await engineer.ask("get_section_time", { section: "sector 1", reference: "session-best" })).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/fewer than two/i) });
  expect(await engineer.ask("get_car_dynamics", { laps: "last" })).toMatchObject({ status: "unavailable" });

  await engineer.driveTo(race.range(lapStart(3))[1]);
  // The first metres are all there is, and the answer has to say so.
  expect(await engineer.ask("get_lap_trace", { lap: "current", channels: ["motion.speed"] })).toMatchObject({ status: "ok", data: { lap: 3 }, limitations: [expect.any(String)] });
  const { channels: [speed] } = await engineer.data("get_lap_trace", { lap: 2, channels: ["motion.speed"] });
  const recorded = race.lapFrames(raceUid, 2).map((frame) => race.carBytes(frame, F1_PACKET_IDS.CAR_TELEMETRY, 60).readUInt16LE(0) / 3.6);
  expect(speed!.max).toBeCloseTo(Math.max(...recorded), 1);
  expect(speed!.min).toBeCloseTo(Math.min(...recorded), 1);
  expect(speed!.mean).toBeCloseTo(mean(recorded), 1);
}, DRIVE_TIMEOUT_MS);

test("position, gaps, pace, history and trace match the game's own bytes", async () => {
  const frame = race.find((data) => data.lap === 5 && data.currentLapS >= 30);
  await engineer.driveTo(race.range(frame)[1]);
  const player = race.lapData(frame);
  const laps = [2, 3, 4, 5].map((lap) => ({ start: lapStart(lap), lap: lap - 1, data: race.lapData(lapStart(lap)) }));

  expect(await engineer.data("get_race_status", {})).toMatchObject({ position: player.position, lap: player.lap, totalLaps: 5, lapsRemaining: 1, inPit: false, sessionType: "race" });

  const ahead = race.carAt(frame, player.position - 1)!;
  const gapsAtLine = laps.map(({ start }) => race.gapToCarAheadS(start, race.lapData(start, ahead.car).position));
  const gains = gapsAtLine.slice(1).map((gap, index) => gapsAtLine[index]! - gap);
  expect(await engineer.data("get_gaps", { target: "next" })).toMatchObject({
    position: ahead.data.position, relation: "ahead", gapS: expect.closeTo(player.gapToAheadS, 2), lastLapS: expect.closeTo(ahead.data.lastLapS, 2),
    catch: { state: "not-closing", gainSPerLap: expect.closeTo(mean(gains), 2), laps: null },
  });
  expect(race.carAt(frame, player.position + 1)).toBeNull();
  expect(await engineer.ask("get_gaps", { target: "behind" })).toMatchObject({ status: "unavailable" });
  expect(await engineer.ask("get_gaps", { target: "Player" })).toMatchObject({ status: "ambiguous", options: [expect.stringContaining("P1"), expect.stringContaining("P2")] });

  const valid = laps.slice(1).map(({ data }) => data.lastLapS);
  expect(await engineer.data("get_pace", {})).toMatchObject({
    averageLapS: expect.closeTo(mean(valid), 2), bestLapS: expect.closeTo(Math.min(...valid), 2),
    recentLaps: laps.map(({ lap, data }) => ({ lap, timeS: expect.closeTo(data.lastLapS, 2), valid: lap > 1 })),
  });

  const bias = race.carBytes(frame, F1_PACKET_IDS.CAR_STATUS, 55).readUInt8(3);
  expect((await engineer.data("get_session_data", { search: "brake bias" })).values).toContainEqual({ name: "brakes.brake-bias", state: "ok", unit: "%", value: bias });
  const everything = await engineer.data("get_session_data", { search: "tyre car lap position speed" });
  expect(everything.values.length).toBeLessThanOrEqual(20);
  expect(everything.otherNames.length).toBeLessThanOrEqual(40);

  const history = await engineer.data("get_session_history", { kind: "laps" });
  expect(history.rows.slice(0, 4)).toEqual(laps.map(({ lap, data }) => expect.objectContaining({ lap, timeS: expect.closeTo(data.lastLapS, 2) })));
  expect((await engineer.data("get_session_history", { kind: "positions" })).rows).toEqual(laps.map(({ lap, start }) => {
    const finish = race.lapFrames(raceUid, lap).at(-1)!;
    return expect.objectContaining({ lap, position: race.lapData(finish.index < start.index ? finish : start).position });
  }));
  expect((await engineer.data("get_session_history", { kind: "stints" })).rows).toEqual([expect.objectContaining({ stint: 1, firstLap: 1, laps: 4 })]);
  const passed = race.find((data) => data.position === 2);
  const lost = race.find((data) => data.position === 3, passed);
  for (const [change, position] of [[passed, 2], [lost, 3]] as const) {
    const { lap } = race.lapData(change);
    const events = (await engineer.data("get_session_history", { kind: "events", fromLap: lap, toLap: lap })).rows;
    expect(events).toContainEqual(expect.objectContaining({ event: "position-changed", position, lap, sessionTimeS: expect.closeTo(change.timeS, 0) }));
  }

  const trace = await engineer.data("get_lap_trace", { lap: "current", channels: ["motion.speed"] });
  const current = race.lapFrames(raceUid, 5).filter(({ index }) => index <= frame.index);
  const samples = trace.channels[0]!.samples;
  expect(trace).toMatchObject({ lap: 5 });
  expect(samples.at(-1)!.timeS).toBeGreaterThan(29);
  const speedAt = (at: RawFrame) => race.carBytes(at, F1_PACKET_IDS.CAR_TELEMETRY, 60).readUInt16LE(0) / 3.6;
  for (const { timeS, distanceM, value } of samples) {
    const matches = current.some((raw) => {
      const data = race.lapData(raw);
      if (Math.abs(data.currentLapS - timeS) > 0.001 || Math.abs(data.lapDistanceM - distanceM!) > 0.1) return false;
      // The game sends speed after lap data, so a frame can still carry the speed of the one before it.
      return [raw, race.frames[race.frames.indexOf(raw) - 1]!].some((at) => Math.abs(speedAt(at) - value) < 0.01);
    });
    expect(matches, `${value} m/s at ${timeS} s, ${distanceM} m`).toBe(true);
  }
}, DRIVE_TIMEOUT_MS);

test("a corner against a rival matches both cars' own distances", async () => {
  const { segments } = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../../../packages/game-f1-2025-metadata/assets/catalog/tracks/mexico-city-segments.json"), "utf8")) as { segments: { key: string; startFrac: number; endFrac: number }[] };
  const trackLengthM = race.latest(lapStart(2), F1_PACKET_IDS.SESSION).readUInt16LE(F1_HEADER_SIZE + 4);
  const now = race.find((data) => data.lap === 5 && data.currentLapS >= 30);
  const ahead = race.carAt(now, race.lapData(now).position - 1)!;
  const secondsIn = (key: string, car?: number) => {
    const { startFrac, endFrac } = segments.find((segment) => segment.key === key)!;
    const lap = race.lapFrames(raceUid, 4, car).map((frame) => race.lapData(frame, car));
    const timeAt = (distanceM: number) => {
      const next = lap.findIndex(({ lapDistanceM }) => lapDistanceM >= distanceM);
      const [before, after] = [lap[next - 1]!, lap[next]!];
      return before.currentLapS + ((distanceM - before.lapDistanceM) / (after.lapDistanceM - before.lapDistanceM)) * (after.currentLapS - before.currentLapS);
    };
    return timeAt(endFrac * trackLengthM) - timeAt(startFrac * trackLengthM);
  };
  for (const [turn, key] of [["turn 1", "t1"], ["turn 4", "t4"], ["turn 12", "t12"]] as const) {
    const { sections: [row, ...others], ...compared } = await engineer.data("compare_section", { target: "next", section: turn, lap: "last" });
    expect(others).toEqual([]);
    expect(compared).toMatchObject({ carId: String(ahead.car), compared: "last", playerLap: 4, rivalLap: 4 });
    const [playerS, rivalS] = [secondsIn(key), secondsIn(key, ahead.car)];
    // RaceIQ's map is 5 m shorter than the game's lap, which moves a corner for both cars alike.
    expect(Math.abs(row!.playerS - playerS), turn).toBeLessThan(0.1);
    expect(Math.abs(row!.rivalS - rivalS), turn).toBeLessThan(0.1);
    // The game refreshes other cars a frame or two late, so three frames is as exact as the recording gets.
    expect(Math.abs(row!.lossS - (playerS - rivalS)), turn).toBeLessThan(0.05);
    for (const speed of [row!.playerMinSpeedKmh, row!.rivalMinSpeedKmh]) expect(speed, turn).toBeGreaterThan(30);
  }
  const losses = (await engineer.data("compare_section", { target: "next", lap: "last" })).sections.map(({ lossS }) => lossS);
  expect(losses).toHaveLength(3);
  expect(losses).toEqual(losses.toSorted((a, b) => b - a));
});

test("sector losses rank as the game timed them, unknown corners are asked about, and balance names corner and phase", async () => {
  const sectors = [2, 3, 4].map((lap) => {
    const last = race.lapData(race.lapFrames(raceUid, lap).at(-1)!);
    const { lastLapS } = race.lapData(lapStart(lap + 1));
    return [last.sector1S, last.sector2S, lastLapS - last.sector1S - last.sector2S];
  });
  for (const sector of [0, 1, 2]) {
    const times = sectors.map((lap) => lap[sector]!);
    const rows = await engineer.data("get_section_time", { section: `sector ${sector + 1}`, reference: "session-best" });
    expect(rows).toEqual([expect.objectContaining({
      averageS: expect.closeTo(mean(times), 2), referenceS: expect.closeTo(Math.min(...times), 2), lastS: expect.closeTo(times.at(-1)!, 2),
      lossS: expect.closeTo(mean(times) - Math.min(...times), 2), lapsMeasured: 3, brakeLaterM: null, throttleLaterM: null,
    })]);
  }
  const losses = (await engineer.data("get_section_time", { reference: "session-best" })).map(({ lossS }) => lossS);
  expect(losses.length).toBeGreaterThan(1);
  expect(losses).toEqual(losses.toSorted((a, b) => b - a));
  expect((await engineer.ask("get_section_time", { section: "the chicane of doom", reference: "session-best" })).status).toBe("ambiguous");

  const dynamics = await engineer.data("get_car_dynamics", { laps: "last" });
  const sectionsOfTrack = await engineer.sections();
  expect(dynamics.corners.length).toBeGreaterThan(0);
  const lapG = race.lapFrames(raceUid, 4).map((frame) => race.carBytes(frame, F1_PACKET_IDS.MOTION, 60).readFloatLE(36));
  for (const { section, phase, metrics } of dynamics.corners) {
    // A named corner comes with its number here, and without it in the list of sections.
    expect(sectionsOfTrack).toContain(section.replace(/ \([\d-]+\)$/, ""));
    expect(["entry", "middle", "exit"]).toContain(phase);
    expect(Math.abs(metrics.lateralG!.max)).toBeLessThanOrEqual(Math.max(...lapG.map(Math.abs)) + 0.01);
  }
});

test("qualifying names the car ahead but has no gap to it", async () => {
  const qualifying = new F1Recording(recordingPath("f1-2025-2026-04-09T21-34-10-190Z.bin.gz"));
  const joined = qualifying.find((data) => data.currentLapS > 70);
  const frame = qualifying.find((data) => data.currentLapS > 82);
  const session = new RecordedSession("f1-2025", qualifying.datagrams, qualifying.range(joined)[0]);
  try {
    await session.driveTo(qualifying.range(frame)[1]);
    const player = qualifying.lapData(frame);
    expect(await session.data("get_race_status", {})).toMatchObject({ position: player.position, sessionType: "one-shot-qualifying" });
    expect(await session.data("get_gaps", { target: "next" })).toMatchObject({
      position: qualifying.carAt(frame, player.position - 1)!.data.position, relation: "ahead", gapS: null, bestLapS: null, bestLapDeltaS: null,
    });
  } finally {
    await session.finish();
  }
}, DRIVE_TIMEOUT_MS);

test("a game without rival data says so and still reads the car", async () => {
  const datagrams = readUdpDump(recordingPath("fm-2023-with-pitting.bin.gz"), FORZA_FRAME + 1);
  const frame = datagrams[FORZA_FRAME]!;
  const session = new RecordedSession("fm-2023", datagrams, FORZA_RACE_START);
  try {
    await session.driveTo(FORZA_FRAME);
    expect(await session.ask("get_gaps", { target: "next" })).toMatchObject({ status: "unavailable", reason: expect.any(String) });
    expect(await session.ask("compare_section", { target: "next", lap: "last" })).toMatchObject({ status: "unavailable", reason: expect.any(String) });
    expect(await session.data("get_race_status", {})).toMatchObject({ position: frame.readUInt8(302) });
    expect((await session.data("get_session_data", { channels: ["motion.speed"] })).values).toEqual([expect.objectContaining({ state: "ok", value: expect.closeTo(frame.readFloatLE(244), 1) })]);
  } finally {
    await session.finish();
  }
}, DRIVE_TIMEOUT_MS);
