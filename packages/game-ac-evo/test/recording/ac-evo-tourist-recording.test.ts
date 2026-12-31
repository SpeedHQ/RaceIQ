import { beforeAll, describe, expect, test } from "bun:test";
import { gunzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { iterateAcEvoRecordingRecords } from "../support/recordings";
import { createAcEvoParserCache, parseAcEvoBuffers } from "../../src/parser";
import { parseAcEvoLapIndex } from "../../src/lap-index";
import { unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import type { CapturedLap } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { KunosDetectorEngine, type KunosLapCapture } from "@raceiq/telemetry-core/processor/kunos-engine";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import { LapDetectorAcEvo } from "../../src/lap-detector";
import { isAcEvoTouristLayout } from "../../src/layout-policy";
import { combineRecordingParts } from "@raceiq/backend-core/session-capture/combine-recording-parts";
import { normalizeTelemetryPacket } from "@raceiq/telemetry-core/telemetry/normalization";
import { NativeAttributionTracker } from "@raceiq/game-sdk/lap-detection/native-attribution";
import type { DriverAttributionStint } from "@raceiq/shared/driver-attribution";

const RECORDING_PARTS = [
  "packages/test-fixtures/artifacts/sessions/ac-evo-tourist-2026-10-10.bin.gz.part1",
  "packages/test-fixtures/artifacts/sessions/ac-evo-tourist-2026-10-10.bin.gz.part2",
];

type Finish = { time: number; valid: boolean | null | undefined; segment: number };
let capture: Buffer;
let fullFinishes: Finish[] = [];
let compactFinishes: Finish[] = [];
let detectedLaps: CapturedLap[] = [];
let drivenStints: DriverAttributionStint[] = [];
let detectedWindows: { packets: TelemetryPacket[]; lapTime: number; isValid: boolean }[] = [];

type CaptureEvent =
  | { kind: "segment-boundary" }
  | {
    kind: "frame";
    pages: { physics: Buffer; graphics: Buffer; staticData: Buffer };
    timeMs: number;
    offset: number;
    /** Only warms the parser cache; lap detection skips it. */
    isContext: boolean;
  };

function* captureEvents(bytes: Buffer): Generator<CaptureEvent> {
  let isContext = false;
  for (const record of iterateAcEvoRecordingRecords(bytes)) {
    if (record.kind === "frame") {
      const pages = unpackTriplet(record.frame);
      if (pages) yield { kind: "frame", pages, timeMs: record.frameTimeMs ?? 0, offset: record.offset, isContext };
      continue;
    }
    if (record.kind === "segment-context") isContext = true;
    if (record.kind === "segment-context-end") isContext = false;
    if (record.kind === "segment-boundary") {
      isContext = false;
      yield { kind: "segment-boundary" };
    }
  }
}

function completesLap(packet: { LapNumber: number; LastLap: number }, previousLapNumber: number): boolean {
  return previousLapNumber >= 0 && packet.LapNumber > previousLapNumber && packet.LastLap > 0;
}

function replay(parser: "full" | "compact"): Finish[] {
  const parse = parser === "full" ? parseAcEvoBuffers : parseAcEvoLapIndex;
  const finishes: Finish[] = [];
  let segment = 0;
  let cache = createAcEvoParserCache();
  let previousLapNumber = -1;
  for (const event of captureEvents(capture)) {
    if (event.kind === "segment-boundary") {
      segment++;
      cache = createAcEvoParserCache();
      previousLapNumber = -1;
      continue;
    }
    const packet = parse(event.pages.physics, event.pages.graphics, event.pages.staticData, cache, event.timeMs);
    if (!packet || event.isContext) continue;
    if (completesLap(packet, previousLapNumber)) finishes.push({ time: packet.LastLap, valid: packet.acc?.isValidLap, segment });
    previousLapNumber = packet.LapNumber;
  }
  return finishes;
}

async function replayFullDetector(): Promise<CapturedLap[]> {
  const laps: CapturedLap[] = [];
  let db = new CapturingDbAdapter();
  let detector = new LapDetectorAcEvo({ db, callbacks: { onLapComplete: (event) => detectedWindows.push(event) } });
  let tracker = new NativeAttributionTracker();
  let cache = createAcEvoParserCache();
  for (const event of captureEvents(capture)) {
    if (event.kind === "segment-boundary") {
      await detector.finalizeCurrentSession();
      laps.push(...db.laps);
      db = new CapturingDbAdapter();
      detector = new LapDetectorAcEvo({ db, callbacks: { onLapComplete: (lap) => detectedWindows.push(lap) } });
      tracker = new NativeAttributionTracker();
      cache = createAcEvoParserCache();
      continue;
    }
    const packet = parseAcEvoBuffers(event.pages.physics, event.pages.graphics, event.pages.staticData, cache, event.timeMs);
    if (!packet || event.isContext) continue;
    if (!isAcEvoTouristLayout(packet)) throw new Error("Capture frame lost AC EVO tourist source identity");
    normalizeTelemetryPacket(packet);
    tracker.observe(packet, [{ gameId: "ac-evo", source: "ac-evo-shared-memory", actorId: "ac-evo-control:local-player", revision: 1 }], event.timeMs);
    await detector.feed(packet, event.offset);
  }
  await detector.finalizeCurrentSession();
  laps.push(...db.laps);
  drivenStints = tracker.stints;
  return laps;
}


beforeAll(async () => {
  const recording = await combineRecordingParts(RECORDING_PARTS);
  try {
    capture = gunzipSync(readFileSync(recording.path));
  } finally {
    recording.cleanup();
  }
  fullFinishes = replay("full");
  compactFinishes = replay("compact");
  detectedLaps = await replayFullDetector();
}, 120_000);


function touristPacket(overrides: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return {
    gameId: "ac-evo",
    TimestampMS: 0,
    CurrentLap: 0.5,
    LastLap: 0,
    LapNumber: 1,
    DistanceTraveled: 0,
    IsRaceOn: 1,
    acc: { isValidLap: true },
    ...overrides,
  } as TelemetryPacket;
}

function createTouristEngine(captures: KunosLapCapture[]): KunosDetectorEngine {
  return new KunosDetectorEngine({
    createSession: async () => {},
    backfillSessionIdentifiers: () => {},
    isPitOnly: () => false,
    isOpenRoute: () => true,
    emitLap: async (capture) => { captures.push(capture); },
  });
}

describe("AC EVO tourist timed-attempt lifecycle", () => {
  test("count advance completes with equal source times; post-finish transit never duplicates", async () => {
    const captures: KunosLapCapture[] = [];
    const engine = createTouristEngine(captures);
    for (const packet of [
      touristPacket({ CurrentLap: 0.5, DistanceTraveled: 0 }),
      touristPacket({ CurrentLap: 150, DistanceTraveled: 5000 }),
      touristPacket({ CurrentLap: 400, DistanceTraveled: 18000 }),
      touristPacket({ CurrentLap: 0.5, LastLap: 401.277, LapNumber: 2, DistanceTraveled: 18800 }),
      touristPacket({ CurrentLap: 30, LastLap: 401.277, LapNumber: 2, DistanceTraveled: 19500 }),
      touristPacket({ CurrentLap: 0.4, LastLap: 401.277, LapNumber: 2, DistanceTraveled: 20000 }),
      touristPacket({ CurrentLap: 400, LastLap: 401.277, LapNumber: 2, DistanceTraveled: 38000 }),
      touristPacket({ CurrentLap: 0.5, LastLap: 401.277, LapNumber: 3, DistanceTraveled: 38800 }),
    ]) await engine.feed(packet);
    await engine.finalize();
    expect(captures.map(({ lapTime }) => lapTime)).toEqual([401.277, 401.277]);
    expect(captures.every(({ invalidReason }) => invalidReason === undefined)).toBe(true);
    expect(captures[0].packets.every(({ DistanceTraveled }) => DistanceTraveled < 19500)).toBe(true);
  });

  test("delayed finish metadata retains boundary; reset saves invalid attempt without teleport", async () => {
    const captures: KunosLapCapture[] = [];
    const engine = createTouristEngine(captures);
    for (const packet of [
      touristPacket({ CurrentLap: 0.5, DistanceTraveled: 0 }),
      touristPacket({ CurrentLap: 150, DistanceTraveled: 5000 }),
      touristPacket({ CurrentLap: 400, DistanceTraveled: 18000 }),
      touristPacket({ CurrentLap: 0.5, LastLap: 0, LapNumber: 2, DistanceTraveled: 18800 }),
      touristPacket({ CurrentLap: 20, LastLap: 0, LapNumber: 2, DistanceTraveled: 19200 }),
      touristPacket({ CurrentLap: 20.1, LastLap: 401.277, LapNumber: 2, DistanceTraveled: 19210 }),
      touristPacket({ CurrentLap: 0.5, LastLap: 401.277, DistanceTraveled: 19220, LapNumber: 2 }),
      touristPacket({ CurrentLap: 400, DistanceTraveled: 21000, LapNumber: 2 }),
      touristPacket({ CurrentLap: 400.1, DistanceTraveled: 300, LapNumber: 2 }),
      touristPacket({ CurrentLap: 0.5, DistanceTraveled: 100, LapNumber: 2 }),
      touristPacket({ CurrentLap: 200, DistanceTraveled: 10000, LapNumber: 2 }),
      touristPacket({ CurrentLap: 0.5, LastLap: 300, LapNumber: 3, DistanceTraveled: 19000 }),
    ]) await engine.feed(packet);
    await engine.finalize();
    expect(captures.map(({ lapTime, invalidReason }) => [lapTime, invalidReason])).toEqual([
      [401.277, undefined],
      [400, "car reset"],
      [300, undefined],
    ]);
    expect(captures[1].packets.some(({ DistanceTraveled }) => DistanceTraveled === 300)).toBe(false);
    expect(captures[1].lapNumber).toBe(2);
    expect(captures[2].lapNumber).toBe(3);
  });
  test("distance reset on timer boundary ends attempt and arms next valid start", async () => {
    const captures: KunosLapCapture[] = [];
    const engine = createTouristEngine(captures);
    for (const packet of [
      touristPacket({ CurrentLap: 0.5, DistanceTraveled: 0 }),
      touristPacket({ CurrentLap: 150, DistanceTraveled: 5000 }),
      touristPacket({ CurrentLap: 400, DistanceTraveled: 18000 }),
      touristPacket({ CurrentLap: 0.5, DistanceTraveled: 100, LapNumber: 2 }),
      touristPacket({ CurrentLap: 0.5, DistanceTraveled: 200, LapNumber: 2 }),
      touristPacket({ CurrentLap: 200, DistanceTraveled: 10000, LapNumber: 2 }),
      touristPacket({ CurrentLap: 0.5, DistanceTraveled: 19000, LapNumber: 3, LastLap: 300 }),
    ]) await engine.feed(packet);
    await engine.finalize();
    expect(captures.map(({ lapNumber, invalidReason }) => [lapNumber, invalidReason])).toEqual([
      [1, "car reset"],
      [2, undefined],
    ]);
    expect(captures[0].packets.some(({ DistanceTraveled }) => DistanceTraveled === 100)).toBe(false);
    expect(captures[1].packets[0].DistanceTraveled).toBe(200);
  });


  test("activity restart while paused ends the attempt and records the restarted run as a new lap", async () => {
    const captures: KunosLapCapture[] = [];
    const engine = createTouristEngine(captures);
    for (const packet of [
      touristPacket({ CurrentLap: 0, DistanceTraveled: 0 }),
      touristPacket({ CurrentLap: 11.451, DistanceTraveled: 37 }),
      touristPacket({ CurrentLap: 11.451, DistanceTraveled: 37, IsRaceOn: 0 }),
      touristPacket({ CurrentLap: 0, DistanceTraveled: 37, IsRaceOn: 0 }),
      touristPacket({ CurrentLap: 11.451, DistanceTraveled: 37, IsRaceOn: 0 }),
      touristPacket({ CurrentLap: 0, DistanceTraveled: 37, IsRaceOn: 0 }),
      touristPacket({ CurrentLap: 0, DistanceTraveled: 37, IsRaceOn: 0 }),
      touristPacket({ CurrentLap: 0, DistanceTraveled: 38 }),
      touristPacket({ CurrentLap: 60, DistanceTraveled: 1500 }),
      touristPacket({ CurrentLap: 0.5, LastLap: 118.98, LapNumber: 2, DistanceTraveled: 2800 }),
    ]) await engine.feed(packet);
    await engine.finalize();
    expect(captures.map(({ lapNumber, lapTime, invalidReason }) => [lapNumber, lapTime, invalidReason])).toEqual([
      [1, 11.451, "restarted"],
      [2, 118.98, undefined],
    ]);
    expect(captures[1].packets[0].DistanceTraveled).toBe(38);
  });

  test("mid-attempt attachment does not fabricate timed attempts", async () => {
    const captures: KunosLapCapture[] = [];
    const engine = createTouristEngine(captures);
    for (let index = 0; index < 12; index++) {
      await engine.feed(touristPacket({ CurrentLap: 12 + index, DistanceTraveled: index * 1000 }));
    }
    await engine.finalize();
    expect(captures).toHaveLength(0);
  });
});

describe("AC EVO tourist source finish metadata", () => {
  test("full parser preserves both completed source times and valid flags", () => {
    const expected = [401.277, 398.781];
    for (const time of expected) {
      expect(fullFinishes.some((finish) => finish.time === time && finish.valid === true)).toBe(true);
    }
    expect(fullFinishes.some((finish) => finish.time === 448.243 || finish.time === 1184.841)).toBe(false);
  });

  test("compact parser preserves identical source finish times and valid flags", () => {
    for (const time of [401.277, 398.781]) {
      expect(compactFinishes.some((finish) => finish.time === time && finish.valid === true)).toBe(true);
    }
    expect(compactFinishes.filter((finish) => finish.time === 401.277 || finish.time === 398.781).length).toBeGreaterThanOrEqual(2);
  });
  test("driving a 0.9.1 lap is Self apart from the half-second stalls in the recording", () => {
    const { source } = detectedLaps.find((lap) => lap.lapTime === 398.781)!.driverAttribution!;
    const duringLap = drivenStints.filter((stint) => stint.startMs < source.endMs && stint.endMs! > source.startMs);
    const drivenMs = duringLap.reduce((total, { attribution, startMs, endMs }) =>
      total + (attribution === "Self" ? Math.min(endMs!, source.endMs) - Math.max(startMs, source.startMs) : 0), 0);
    expect(drivenMs).toBeGreaterThan(395_000);
    expect(duringLap.filter((stint) => stint.attribution !== "Self").every((stint) => stint.attribution === "Unknown" && stint.endMs! - stint.startMs < 600)).toBe(true);
  });

  test("real detector persists only the two valid timed tourist finishes", async () => {
    const finished = detectedLaps.filter((lap) => lap.isValid && lap.invalidReason === null);
    expect(finished.map((lap) => lap.lapTime).sort((a, b) => a - b)).toEqual([398.781, 401.277]);
    expect(detectedLaps.some((lap) => lap.lapTime === 448.243 || lap.lapTime === 1184.841)).toBe(false);

    const windows = detectedWindows.filter((window) => window.isValid);
    expect(windows.map((window) => window.lapTime).sort((a, b) => a - b)).toEqual([398.781, 401.277]);
    for (const window of windows) {
      const first = window.packets[0];
      const last = window.packets[window.packets.length - 1];
      const distance = last.DistanceTraveled - first.DistanceTraveled;
      const endpointDistance = Math.hypot(last.PositionX - first.PositionX, last.PositionZ - first.PositionZ);
      expect(distance).toBeGreaterThan(17_000);
      expect(distance).toBeLessThan(22_000);
      expect(endpointDistance).toBeGreaterThan(1_000);
    }
  });
});
