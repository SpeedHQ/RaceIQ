import { describe, expect, test } from "bun:test";
import { F1_2025_LAP_DETECTOR_POLICY } from "@raceiq/game-f1-2025/lap-policy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { OrdinalDetectorEngine } from "@raceiq/telemetry-core/processor/ordinal-engine";
import { packet as fixturePacket } from "@raceiq/telemetry-core/test-support/telemetry/resolver";

function telemetry(values: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return fixturePacket("f1-2025", {
    carId: "car",
    trackId: "track",
    LapNumber: 1,
    CurrentLap: 1,
    LastLap: 0,
    DistanceTraveled: 100,
    TimestampMS: 1_000,
    ...values,
  });
}

function engineFixture() {
  let now = 1_000;
  const persisted: Array<{ offset: number | null; count: number }> = [];
  let engine: OrdinalDetectorEngine;
  engine = new OrdinalDetectorEngine({
    now: () => now++,
    createSession: async (packet) => ({ carId: "car", trackId: "track", gameId: packet.gameId, sessionUID: packet.sessionUID }),
    finalizeLap: async (_packet, state) => {
      engine.trimRunningStartPackets();
      persisted.push({ offset: state.lapByteOffset, count: state.lapFrameCount });
      return true;
    },
    finalizeIncompleteLap: async () => undefined,
    finalizeStaleLap: async () => undefined,
    finalizeSession: async () => undefined,
  }, { bypassPacketRateFilter: true, policy: F1_2025_LAP_DETECTOR_POLICY });
  return { engine, persisted };
}

async function feed(engine: OrdinalDetectorEngine, values: Partial<TelemetryPacket>, offset: number, ordinal: number): Promise<void> {
  engine.observeSourceRecord(offset, offset + 10, ordinal);
  await engine.feed(telemetry(values), offset, ordinal);
}

async function longLap(): Promise<OrdinalDetectorEngine> {
  const { engine } = engineFixture();
  for (let index = 0; index < 35; index++) {
    await feed(engine, { sessionUID: "race", CurrentLap: 10 + index, DistanceTraveled: 100 + index * 50, TimestampMS: 10_000 + index * 1_000 }, index * 10, index);
  }
  return engine;
}

const rewound = { sessionUID: "race", CurrentLap: 12, DistanceTraveled: 200, TimestampMS: 12_000 };

describe("F1 2025 lap policy", () => {
  test.each([1, 3])("keeps the full F1 lap %d when a flashback crosses the finish line again", async (lap) => {
    const { engine, persisted } = engineFixture();
    let ordinal = 10;
    const push = (lapNumber: number, currentLap: number, lastLap: number, timestamp: number) => {
      const index = ordinal++;
      return feed(engine, {
        gameId: "f1-2025", sessionUID: "qualifying", LapNumber: lapNumber,
        CurrentLap: currentLap, LastLap: lastLap, TimestampMS: timestamp,
      }, index * 10, index);
    };
    for (let index = 0; index < 35; index++) await push(lap, index * 2, 81, 10_000 + index * 2_000);
    await push(lap + 1, 0, 70.397, 80_397);
    await push(lap + 1, 3, 70.397, 83_397);
    const recrossingOffset = ordinal * 10;
    await push(lap, 67.398, 81, 77_398);
    await push(lap, 70.402, 81, 80_402);
    const nextLapOffset = ordinal * 10;
    await push(lap + 1, 0, 70.407, 80_407);
    await push(lap + 1, 69, 70.407, 149_407);
    await push(lap + 2, 0, 70, 150_407);

    expect(persisted).toEqual([{ offset: 100, count: 35 }, { offset: nextLapOffset, count: 2 }]);
    const transitions = engine.drainOwnershipTransitions();
    expect(transitions.filter(({ kind, window }) => kind === "window-finalized" && window?.lapNumber === lap)).toHaveLength(1);
    expect(transitions.find(({ kind, window }) => kind === "window-abandoned" && window?.startOffset === recrossingOffset)?.window).toMatchObject({
      lapNumber: lap, frameCount: 2,
    });
  });

  test("keeps F1 lap numbers reusable in a new session after an unfinished recrossing", async () => {
    const { engine, persisted } = engineFixture();
    const push = (ordinal: number, sessionUID: string, values: Partial<TelemetryPacket>) =>
      feed(engine, { gameId: "f1-2025", sessionUID, ...values }, ordinal * 10, ordinal);
    await push(10, "first", { LapNumber: 1, CurrentLap: 70 });
    await push(11, "first", { LapNumber: 2, CurrentLap: 0, LastLap: 71 });
    await push(12, "first", { LapNumber: 1, CurrentLap: 65 });
    await push(13, "second", { LapNumber: 1, CurrentLap: 0 });
    await push(14, "second", { LapNumber: 2, CurrentLap: 0, LastLap: 72 });

    expect(persisted).toEqual([{ offset: 100, count: 1 }, { offset: 130, count: 1 }]);
    const transitions = engine.drainOwnershipTransitions();
    expect(transitions.some(({ kind }) => kind === "final-incomplete")).toBe(false);
    expect(transitions.some(({ kind, window }) => kind === "window-abandoned" && window?.startOffset === 120)).toBe(true);
  });

  test("keeps the lap buffer and marks a long same-lap flashback as a rewind", async () => {
    const engine = await longLap();
    await feed(engine, rewound, 350, 35);
    expect(engine.state.lapBuffer).toHaveLength(36);
    expect(engine.state.invalidReason).toBe("rewind");
  });

  test("checkpoints a long same-lap flashback", async () => {
    const engine = await longLap();
    expect(engine.shouldCheckpoint(telemetry(rewound))).toBe(true);
  });

  test("resets the lap on a restart with a forward timestamp", async () => {
    const engine = await longLap();
    await feed(engine, { sessionUID: "race", CurrentLap: 0, DistanceTraveled: 100, TimestampMS: 45_000 }, 350, 35);
    expect(engine.state.lapBuffer).toHaveLength(1);
    expect(engine.state.invalidReason).toBeNull();
  });
});
