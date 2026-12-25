import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { CapturingDbAdapter } from "@raceiq/game-sdk/telemetry/pipeline-ports";
import type { LapOwnershipTransition } from "@raceiq/game-sdk/lap-detection/types";
import { LapDetector } from "@raceiq/game-sdk/lap-detection/detector";
import { initServerGameAdapters } from "../../../src/games/init";
import { createLiveGameParserCodec } from "../../../src/session-capture/live-game-codecs";

test("GT7 live checkpoint restores the next frame and attributes a resolved track to the session", async () => {
  initGameAdapters(true);
  initServerGameAdapters(true);
  const frame = await readFile(new URL("../../../../../packages/game-gt7/test/fixtures/gt7-format-c-packet.udp", import.meta.url));
  const codec = createLiveGameParserCodec("gt7");
  const state = codec.createState();
  const first = codec.parseFrame(frame, state, 1000)!;
  const restored = codec.restoreState(codec.captureState(state));
  expect(codec.parseFrame(frame, restored, 1100)).toEqual(codec.parseFrame(frame, state, 1100));

  const db = new CapturingDbAdapter();
  const detector = new LapDetector({ db, bypassPacketRateFilter: true });
  await detector.feed(first);
  expect(db.sessions[0]).toMatchObject({ gameId: "gt7", carId: "2184", trackId: "unknown", sessionType: "time-trial" });
  await detector.feed({ ...first, trackId: "deep-forest", LapNumber: 2, TimestampMS: 1200 });
  expect(db.sessions[0]).toMatchObject({ carId: "2184", trackId: "deep-forest" });
  expect(detector.session?.trackId).toBe("deep-forest");
  await detector.finalizeCurrentSession();
});

test("GT7 native timer starts ownership at the line instead of the untimed outlap", async () => {
  initGameAdapters(true);
  initServerGameAdapters(true);
  const frame = await readFile(new URL("../../../../../packages/game-gt7/test/fixtures/gt7-format-c-packet.udp", import.meta.url));
  const codec = createLiveGameParserCodec("gt7");
  const packet = codec.parseFrame(frame, codec.createState(), 1000)!;
  const db = new CapturingDbAdapter();
  const detector = new LapDetector({ db, bypassPacketRateFilter: true });
  const transitions: LapOwnershipTransition[] = [];
  detector.subscribeOwnership(transition => transitions.push(transition));
  const feed = async (p: typeof packet, ordinal: number) => {
    const offset = ordinal * 380;
    detector.observeSourceRecord(offset, offset + 380, ordinal);
    await detector.feed(p, offset, ordinal);
    detector.drainOwnershipTransitions();
  };

  const outlap = { ...packet, LastLap: 0, CurrentLap: 0, PositionX: 800 };
  await feed(outlap, 0);
  await feed({ ...outlap, TimestampMS: 1017 }, 1);
  const sourceStart = { ...packet, TimestampMS: 1034, LastLap: 0, CurrentLap: 0.017, PositionX: 0, PositionZ: 100,
    gt7: { ...packet.gt7!, nativeLapStarted: true as const } };
  expect(detector.shouldCheckpointBeforeWrite(sourceStart)).toBe(true);
  await feed(sourceStart, 2);
  for (let index = 1; index <= 60; index++) {
    await feed({
      ...packet, TimestampMS: 1034 + index * 200, DistanceTraveled: index * 10,
      LastLap: 0, CurrentLap: index * 0.2,
      PositionX: 100 * Math.sin(index / 60 * 2 * Math.PI),
      PositionZ: 100 * Math.cos(index / 60 * 2 * Math.PI),
    }, 2 + index);
  }
  await feed({ ...packet, LapNumber: 2, LastLap: 12, TimestampMS: 13234, trackId: "0457d4" }, 63);
  await detector.finalizeCurrentSession();
  expect(db.sessions[0]).toMatchObject({ gameId: "gt7", trackId: "0457d4" });
  expect(db.laps[0]).toMatchObject({ lapNumber: 1, lapTime: 12, isValid: true, invalidReason: null, rawByteOffset: 760, rawFrameCount: 61 });
  expect(transitions).toContainEqual(expect.objectContaining({
    kind: "window-abandoned", window: expect.objectContaining({ startOrdinal: 0, frameCount: 2 }),
  }));
});
