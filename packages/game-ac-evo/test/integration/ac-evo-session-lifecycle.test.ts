import { registerGame } from "@raceiq/shared/games/registry";
import { acEvoServerAdapter } from "../../src/index";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
/**
 * AC Evo session lifecycle tests.
 *
 * Regression: sessions used to linger forever after the user exited to the main
 * menu, because LapDetectorAcEvo never nulled `currentSession` while the game
 * process was still running. The fix has two parts:
 *
 *   1. Parser returns null for status=AC_OFF and AC_REPLAY (packets dry up
 *      while in menu / replay viewer).
 *   2. LapDetectorAcEvo.flushStaleLap finalises the session after 10s of
 *      silence — which implies `finalizeCurrentSession` now nulls state.
 */
import { describe, test, expect, afterAll } from "bun:test";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { getServerGame } from "@raceiq/game-sdk/games/registry";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports"
import { LapDetectorAcEvo } from "../../src/lap-detector"
import { stopMaintenanceTasks } from "@raceiq/backend-core/telemetry/live-pipeline";
import { iterateSessionCaptureRecords } from "@raceiq/capture-formats/session/framing";
import {
  captureAcEvoParserCheckpoint, parseAcEvoBuffers, createAcEvoParserCache,
  restoreAcEvoParserCheckpoint,
} from "../../src/parser";
import { AcEvoStatusCheckProcessor } from "../../src/shared-memory";
import { ACEVO_STATUS, GRAPHICS_EVO, PHYSICS, SESSION_STATE, STATIC_EVO } from "@raceiq/capture-formats/ac-evo/structs";
import { ACEVO_PACKED_MAGIC, packTriplet, unpackTriplet } from "@raceiq/capture-formats/kunos/pack-triplet";
import { backendGameHostPorts } from "@raceiq/backend-core/games/host-ports";
import { parsePacket, resetParserState } from "@raceiq/backend-core/games/packet-dispatch";
import { parseAcEvoLapIndex } from "../../src/lap-index";
import { TripletPipeline } from "@raceiq/game-kunos/triplet-pipeline";
import { sessionBinFrames } from "../support/session-frames";

registerGame(acEvoServerAdapter);
registerServerGame(acEvoServerAdapter);

afterAll(() => stopMaintenanceTasks());

const TOTAL_LAP_OFFSET = GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.total_lap;
const CURRENT_LAP_OFFSET = GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.current_lap;
const TIME_LEFT_OFFSET = GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.time_left_ms;
const PHASE_OFFSET = GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.phase_name;
const LIGHTS_ON_OFFSET = GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.lights_on;
const FIXTURE = "packages/test-fixtures/artifacts/sessions/session-ac-evo-mid-2026-04-21T20-24-34-810Z.bin.gz";

// Gunzip the 109MB fixture once — re-decompressing it per test starved the
// 60s test timeout under CI/agent contention (flaky "timed out" reports).
const firstFrame = (() => {
  const raw = Buffer.from(gunzipSync(readFileSync(FIXTURE)));
  const startOffset = 8 + raw.readUInt32LE(4);
  const frameLen = raw.readUInt32LE(startOffset);
  return Buffer.from(raw.subarray(startOffset + 4, startOffset + 4 + frameLen));
})();

const firstTriplet = (() => {
  const triplet = unpackTriplet(firstFrame);
  if (!triplet) throw new Error("failed to unpack fixture triplet");
  return triplet;
})();

function readFirstTriplet(): { physics: Buffer; graphics: Buffer; staticData: Buffer } {
  // clone so overwriting status on one copy doesn't affect the next test
  return {
    physics: Buffer.from(firstTriplet.physics),
    graphics: Buffer.from(firstTriplet.graphics),
    staticData: Buffer.from(firstTriplet.staticData),
  };
}

function setStatus(graphics: Buffer, status: number): Buffer {
  const copy = Buffer.from(graphics);
  copy.writeInt32LE(status, GRAPHICS_EVO.status.offset);
  return copy;
}
describe("AC Evo parser — status gating", () => {
  test("AC_LIVE packet is parsed", () => {
    const t = readFirstTriplet();
    const graphics = setStatus(t.graphics, ACEVO_STATUS.AC_LIVE);
    const packet = parseAcEvoBuffers(t.physics, graphics, t.staticData, createAcEvoParserCache());
    expect(packet).not.toBeNull();
    expect(packet!.IsRaceOn).toBe(1);
  });

  test("AC_PAUSE packet is still parsed (session must survive pause)", () => {
    const t = readFirstTriplet();
    const graphics = setStatus(t.graphics, ACEVO_STATUS.AC_PAUSE);
    const packet = parseAcEvoBuffers(t.physics, graphics, t.staticData, createAcEvoParserCache());
    expect(packet).not.toBeNull();
    expect(packet!.IsRaceOn).toBe(0);
  });

  test("AC_OFF packet returns null (user exited to main menu)", () => {
    const t = readFirstTriplet();
    const graphics = setStatus(t.graphics, ACEVO_STATUS.AC_OFF);
    const packet = parseAcEvoBuffers(t.physics, graphics, t.staticData, createAcEvoParserCache());
    expect(packet).toBeNull();
  });

  test("AC_REPLAY packet returns null (user in replay viewer)", () => {
    const t = readFirstTriplet();
    const graphics = setStatus(t.graphics, ACEVO_STATUS.AC_REPLAY);
    const packet = parseAcEvoBuffers(t.physics, graphics, t.staticData, createAcEvoParserCache());
    expect(packet).toBeNull();
  });
});
test("AC Evo native parser and lap-index projection preserve nested session context", () => {
  const t = readFirstTriplet();
  const graphics = setStatus(t.graphics, ACEVO_STATUS.AC_LIVE);
  const native = parseAcEvoBuffers(t.physics, graphics, t.staticData, createAcEvoParserCache());
  const indexed = parseAcEvoLapIndex(t.physics, graphics, t.staticData, createAcEvoParserCache());
  expect(native).not.toBeNull();
  expect(indexed).not.toBeNull();
  expect(indexed?.acc?.acEvo?.sessionType).toBe(native?.acc?.acEvo?.sessionType);
  expect(indexed).not.toHaveProperty("acEvo");
});

describe("AC Evo live pipeline — status gating", () => {
  test("passes LIVE and PAUSE, excludes OFF and REPLAY, then resumes", async () => {
    const pipeline = new TripletPipeline();
    const acceptedStatuses: number[] = [];
    pipeline.register(
      new AcEvoStatusCheckProcessor(),
      {
        async process(triplet): Promise<undefined> {
          acceptedStatuses.push(
            triplet.graphics.readInt32LE(GRAPHICS_EVO.status.offset),
          );
          return undefined;
        },
      },
    );

    for (const status of [
      ACEVO_STATUS.AC_LIVE,
      ACEVO_STATUS.AC_OFF,
      ACEVO_STATUS.AC_REPLAY,
      ACEVO_STATUS.AC_PAUSE,
      ACEVO_STATUS.AC_LIVE,
    ]) {
      const triplet = readFirstTriplet();
      triplet.graphics = setStatus(triplet.graphics, status);
      await pipeline.process(triplet);
    }

    expect(acceptedStatuses).toEqual([
      ACEVO_STATUS.AC_LIVE,
      ACEVO_STATUS.AC_PAUSE,
      ACEVO_STATUS.AC_LIVE,
    ]);
  });

  test("rapid OFF/REPLAY transitions invalidate native actor evidence before live parsing resumes", async () => {
    for (const inactiveStatus of [ACEVO_STATUS.AC_OFF, ACEVO_STATUS.AC_REPLAY]) {
      resetParserState("ac-evo");
      const pipeline = new TripletPipeline();
      const observations: { actorId: string | null; timestampMs: number }[] = [];
      pipeline.register(new AcEvoStatusCheckProcessor(backendGameHostPorts.ingest), {
        async process(triplet): Promise<undefined> {
          const frame = packTriplet(
            ACEVO_PACKED_MAGIC, 0, 0, triplet.physics, triplet.graphics, triplet.staticData,
          );
          const packet = parsePacket(frame, triplet.frameTimeMs);
          if (packet) observations.push({ actorId: packet.driverActor?.actorId ?? null, timestampMs: packet.TimestampMS });
          return undefined;
        },
      });
      try {
        for (const counter of [1, 2, 3, 4, 5]) {
          const triplet = readFirstTriplet();
          triplet.physics.writeInt32LE(counter, PHYSICS.packetId.offset);
          triplet.physics.writeInt32LE(0, PHYSICS.isAIControlled.offset);
          triplet.graphics.writeInt32LE(counter, GRAPHICS_EVO.packetId.offset);
          triplet.graphics.writeInt32LE(
            counter === 3 ? inactiveStatus : ACEVO_STATUS.AC_LIVE, GRAPHICS_EVO.status.offset,
          );
          triplet.graphics.fill(0, GRAPHICS_EVO.focused_car_id_a.offset, GRAPHICS_EVO.player_car_id_b.offset + 8);
          triplet.graphics.writeBigUInt64LE(0x1000000000000001n, GRAPHICS_EVO.focused_car_id_a.offset);
          triplet.graphics.writeBigUInt64LE(0x1000000000000001n, GRAPHICS_EVO.player_car_id_a.offset);
          triplet.staticData.fill(0, STATIC_EVO.sm_version.offset, STATIC_EVO.ac_evo_version.offset + STATIC_EVO.ac_evo_version.size);
          triplet.staticData.write("1.0", STATIC_EVO.sm_version.offset, "ascii");
          triplet.staticData.write("0.6.2", STATIC_EVO.ac_evo_version.offset, "ascii");
          await pipeline.process({ ...triplet, frameTimeMs: 1000 + counter });
        }
        expect(observations).toEqual([
          { actorId: null, timestampMs: 1001 },
          { actorId: "ac-evo-control:local-player", timestampMs: 1002 },
          { actorId: null, timestampMs: 1004 },
          { actorId: "ac-evo-control:local-player", timestampMs: 1005 },
        ]);
      } finally {
        resetParserState("ac-evo");
      }
    }
  });
});

describe("AC Evo lap detector — session lifecycle", () => {
  test("records AC Evo modes using its own session enum", async () => {
    for (const [ordinal, expected] of [
      [0, "time_attack"], [1, "race"], [2, "hot_stint"], [3, "cruise"],
      [-1, "unknown"], [99, "unknown"],
    ] as const) {
      const t = readFirstTriplet();
      t.staticData.writeInt32LE(ordinal, STATIC_EVO.session.offset);
      t.staticData.fill(0, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.offset + STATIC_EVO.session_name.size);
      const graphics = setStatus(t.graphics, ACEVO_STATUS.AC_LIVE);
      graphics.writeInt32LE(10, TOTAL_LAP_OFFSET);
      const packet = parseAcEvoBuffers(t.physics, graphics, t.staticData, createAcEvoParserCache());
      const db = new CapturingDbAdapter();
      await new LapDetectorAcEvo({ db }).feed(packet!);
      expect(db.sessions[0].sessionType).toBe(expected);
    }
  });

  test.each([[-1, "unknown"], [0, "time_attack"]])("replaces provisional mode %i with the recognized phase name", async (mode, initialType) => {
    const { physics, graphics, staticData } = readFirstTriplet();
    const live = setStatus(graphics, ACEVO_STATUS.AC_LIVE);
    const cache = createAcEvoParserCache();
    const db = new CapturingDbAdapter();
    const detector = new LapDetectorAcEvo({ db });
    const nameOffset = STATIC_EVO.session_name.offset;
    staticData.fill(0, nameOffset, nameOffset + STATIC_EVO.session_name.size);
    staticData.writeInt32LE(mode, STATIC_EVO.session.offset);
    await detector.feed(parseAcEvoBuffers(physics, live, staticData, cache)!);
    expect(db.sessions[0]?.sessionType).toBe(initialType);

    staticData.writeInt32LE(0, STATIC_EVO.session.offset);
    staticData.write("Unrecognized", nameOffset);
    await detector.feed(parseAcEvoBuffers(physics, live, staticData, cache)!);
    expect(db.sessions[0]?.sessionType).toBe(initialType);

    staticData.fill(0, nameOffset, nameOffset + STATIC_EVO.session_name.size);
    staticData.write("Practice", nameOffset);
    await detector.feed(parseAcEvoBuffers(physics, live, staticData, cache)!);
    expect(db.sessions.map(session => session.sessionType)).toEqual(["practice"]);
  });

  test("starts a new session when a race weekend moves from qualifying to race", async () => {
    const { physics, graphics, staticData } = readFirstTriplet();
    const live = setStatus(graphics, ACEVO_STATUS.AC_LIVE);
    const cache = createAcEvoParserCache();
    const db = new CapturingDbAdapter();
    const detector = new LapDetectorAcEvo({ db });
    const nameOffset = STATIC_EVO.session_name.offset;
    const setName = (name: string) => {
      staticData.fill(0, nameOffset, nameOffset + STATIC_EVO.session_name.size);
      staticData.write(name, nameOffset);
    };

    setName("Qualifying");
    await detector.feed(parseAcEvoBuffers(physics, live, staticData, cache)!);
    await detector.feed(parseAcEvoBuffers(physics, live, staticData, cache)!);
    setName("Race");
    live.writeInt32LE(10, TOTAL_LAP_OFFSET);
    await detector.feed(parseAcEvoBuffers(physics, live, staticData, cache)!);

    expect(db.sessions.map(session => session.sessionType)).toEqual(["qualifying", "race"]);
  });

  test("starts a race session when the static page stays on Qualifying, also when RaceIQ joins mid-race", async () => {
    const { physics, graphics, staticData } = readFirstTriplet();
    const live = setStatus(graphics, ACEVO_STATUS.AC_LIVE);
    const db = new CapturingDbAdapter();
    const detector = new LapDetectorAcEvo({ db });
    staticData.fill(0, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.offset + STATIC_EVO.session_name.size);
    staticData.write("Qualifying", STATIC_EVO.session_name.offset);
    const seen: unknown[] = [];
    staticData.writeUInt8(1, STATIC_EVO.is_online.offset);
    for (const [phase, lightsOn] of [["Session", 0], ["Ended", 0], ["Waiting_For_Players", -1], ["RollingStart_Green_Flag", 0], ["Session", -1], ["Ended", -1], ["Waiting_For_Start", 0]] as const) {
      live.writeInt32LE(lightsOn, LIGHTS_ON_OFFSET);
      live.fill(0, PHASE_OFFSET, PHASE_OFFSET + 33);
      live.write(phase, PHASE_OFFSET);
      const packet = parseAcEvoBuffers(physics, live, staticData, createAcEvoParserCache())!;
      expect(parseAcEvoLapIndex(physics, live, staticData, createAcEvoParserCache())?.acc?.acEvo?.sessionType).toBe(packet.acc!.acEvo!.sessionType);
      seen.push(packet.acc!.acEvo!.sessionType);
      await detector.feed(packet);
    }
    expect(seen).toEqual(["qualifying", "qualifying", "race", "race", "race", "race", "qualifying"]);
    expect(db.sessions.map(session => session.sessionType)).toEqual(["qualifying", "race", "qualifying"]);
  });

  test("does not report a race when the static page stays on Race after the server cycles to qualifying", () => {
    const { physics, graphics, staticData } = readFirstTriplet();
    const live = setStatus(graphics, ACEVO_STATUS.AC_LIVE);
    staticData.writeInt32LE(1, STATIC_EVO.session.offset);
    staticData.fill(0, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.offset + STATIC_EVO.session_name.size);
    staticData.write("Race", STATIC_EVO.session_name.offset);
    staticData.writeUInt8(0, STATIC_EVO.is_timed_race.offset);
    live.writeInt32LE(0, TOTAL_LAP_OFFSET);
    live.writeInt32LE(0, CURRENT_LAP_OFFSET);
    staticData.writeUInt8(1, STATIC_EVO.is_online.offset);
    live.writeInt32LE(300_000, TIME_LEFT_OFFSET);
    const setPhase = (phase: string) => {
      live.fill(0, PHASE_OFFSET, PHASE_OFFSET + 33);
      live.write(phase, PHASE_OFFSET);
    };
    const sessionType = () => parseAcEvoBuffers(physics, live, staticData, createAcEvoParserCache())?.acc?.acEvo?.sessionType;
    setPhase("Waiting_For_Players");
    expect(sessionType()).toBe("unknown");
    setPhase("Session");
    expect(sessionType()).toBe("race");
    live.writeInt32LE(0, TIME_LEFT_OFFSET);
    expect(sessionType()).toBe("unknown");
    staticData.writeUInt8(0, STATIC_EVO.is_online.offset);
    live.writeInt32LE(300_000, TIME_LEFT_OFFSET);
    expect(sessionType()).toBe("unknown");
    setPhase("Waiting_For_Players");
    live.writeInt32LE(13, CURRENT_LAP_OFFSET);
    expect(parseAcEvoBuffers(physics, live, staticData, createAcEvoParserCache())?.acc?.acEvo?.sessionType).toBe("race");
    live.writeInt32LE(0, CURRENT_LAP_OFFSET);
    staticData.writeUInt8(1, STATIC_EVO.is_timed_race.offset);
    expect(parseAcEvoBuffers(physics, live, staticData, createAcEvoParserCache())?.acc?.acEvo?.sessionType).toBe("race");
  });
});

/**
 * End-to-end replay of a real recording covering:
 *   LIVE (in race) → PAUSE (pause menu) → OFF (exit to main menu)
 *
 * Captured frames:
 *   - status=2 (LIVE):   3203 frames
 *   - status=3 (PAUSE):  274  frames
 *   - status=0 (OFF):    8124 frames (user in main menu)
 *
 * Expected behaviour:
 *   - Parser gates out all 8124 OFF frames (returns null).
 *   - LIVE + PAUSE frames are parsed as normal.
 *   - Lap detector creates a session and later finalises it when packets stop
 *     arriving (menu exit → parser null → stale timer finalises).
 */
const MENU_EXIT_FIXTURE =
  "packages/test-fixtures/artifacts/sessions/session-ac-evo-menu-exit-2026-04-23T18-11-48-959Z.bin.gz";

function countParsedByStatus(raw: Buffer) {
  const serverGame = getServerGame("ac-evo");
  const parserState = serverGame.createParserState?.() ?? null;
  const statusCounts: Record<number, { total: number; parsed: number }> = {};
  let totalFrames = 0;
  let totalParsed = 0;
  for (const { frame } of sessionBinFrames(raw)) {
    const triplet = unpackTriplet(frame);
    if (!triplet) continue;
    const parsed = serverGame.tryParse(frame, parserState) ? 1 : 0;
    const counts = statusCounts[triplet.graphics.readInt32LE(GRAPHICS_EVO.status.offset)] ??= { total: 0, parsed: 0 };
    counts.total++;
    counts.parsed += parsed;
    totalFrames++;
    totalParsed += parsed;
  }
  return { statusCounts, totalFrames, totalParsed };
}

describe("AC Evo menu-exit recording — e2e", () => {
  test("parser gates all AC_OFF frames, keeps LIVE/PAUSE", async () => {
    const raw = Buffer.from(gunzipSync(readFileSync(MENU_EXIT_FIXTURE)));
    const { statusCounts, totalFrames, totalParsed } = countParsedByStatus(raw);

    // Fixture should contain all three states
    expect(statusCounts[ACEVO_STATUS.AC_LIVE]?.total).toBeGreaterThan(0);
    expect(statusCounts[ACEVO_STATUS.AC_PAUSE]?.total).toBeGreaterThan(0);
    expect(statusCounts[ACEVO_STATUS.AC_OFF]?.total).toBeGreaterThan(0);

    // LIVE + PAUSE always parse; OFF always returns null
    expect(statusCounts[ACEVO_STATUS.AC_LIVE].parsed)
      .toBe(statusCounts[ACEVO_STATUS.AC_LIVE].total);
    expect(statusCounts[ACEVO_STATUS.AC_PAUSE].parsed)
      .toBe(statusCounts[ACEVO_STATUS.AC_PAUSE].total);
    expect(statusCounts[ACEVO_STATUS.AC_OFF].parsed).toBe(0);

    const offTotal = statusCounts[ACEVO_STATUS.AC_OFF].total;
    expect(totalParsed).toBe(totalFrames - offTotal);
  }, { timeout: 60_000 });

  test("detector creates a session during LIVE and finalises after menu exit", async () => {
    const raw = Buffer.from(gunzipSync(readFileSync(MENU_EXIT_FIXTURE)));

    const serverGame = getServerGame("ac-evo");
    const parserState = serverGame.createParserState?.() ?? null;

    const db = new CapturingDbAdapter();
    const detector = new LapDetectorAcEvo({ db });

    let liveSeen = false;
    let firstSessionId: number | null = null;
    for (const { frame } of sessionBinFrames(raw)) {
      const packet = serverGame.tryParse(frame, parserState);
      if (!packet) continue; // AC_OFF / AC_REPLAY → gated
      liveSeen = true;
      await detector.feed(packet);
      if (firstSessionId === null && detector.session) {
        firstSessionId = detector.session.sessionId;
      }
    }

    // Session opened while live packets flowed
    expect(liveSeen).toBe(true);
    expect(firstSessionId).not.toBeNull();
    expect(detector.session).not.toBeNull();

    // Simulate 11s of silence after menu exit — stale timer finalises session
    const originalNow = Date.now, start = originalNow();
    try {
      Date.now = () => start + 11_000;
      await detector.flushStaleLap();
    } finally {
      Date.now = originalNow;
    }
    expect(detector.session).toBeNull();
    expect(db.sessions.length).toBeGreaterThanOrEqual(1);
  }, { timeout: 60_000 });

  test("fixture suffix matches continuous parsing after restoring parser cache", () => {
    const raw = Buffer.from(gunzipSync(readFileSync(FIXTURE)));
    const frames: Buffer[] = [];
    for (const record of iterateSessionCaptureRecords(raw)) {
      if (record.kind !== "frame") continue;
      frames.push(record.frame);
      if (frames.length === 24) break;
    }
    expect(frames.length).toBeGreaterThan(12);
    const continuous = createAcEvoParserCache();
    const prefix = frames.slice(0, 12);
    const suffix = frames.slice(12);
    for (const frame of prefix) {
      const triplet = unpackTriplet(frame);
      if (!triplet) throw new Error("failed to unpack AC Evo fixture triplet");
      parseAcEvoBuffers(triplet.physics, triplet.graphics, triplet.staticData, continuous, 1234);
    }
    const restored = restoreAcEvoParserCheckpoint(captureAcEvoParserCheckpoint(continuous));
    const continuousPackets = suffix.map((frame) => {
      const triplet = unpackTriplet(frame);
      if (!triplet) throw new Error("failed to unpack AC Evo fixture triplet");
      return parseAcEvoBuffers(triplet.physics, triplet.graphics, triplet.staticData, continuous, 1234);
    });
    const restoredPackets = suffix.map((frame) => {
      const triplet = unpackTriplet(frame);
      if (!triplet) throw new Error("failed to unpack AC Evo fixture triplet");
      return parseAcEvoBuffers(triplet.physics, triplet.graphics, triplet.staticData, restored, 1234);
    });
    expect(restoredPackets).toEqual(continuousPackets);
  }, { timeout: 60_000 });
});
