import { describe, expect, test } from "bun:test";
import { packet as fixturePacket } from "../../support/resolver";
import { OrdinalDetectorEngine, type DetectorOwnershipTransition, type OrdinalEngineState } from "../../../src/processor/ordinal-engine";
import { IRacingDetectorEngine } from "../../../src/processor/iracing-engine";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

function telemetry(values: Partial<TelemetryPacket> = {}): TelemetryPacket {
  return fixturePacket("fm-2023", {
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

function engineFixture(persistCompleted = true) {
  let now = 1_000;
  const persisted: Array<{ offset: number | null; count: number }> = [];
  let engine: OrdinalDetectorEngine;
  engine = new OrdinalDetectorEngine({
    now: () => now++,
    createSession: async (packet) => ({ carId: "car", trackId: "track", gameId: packet.gameId, sessionUID: packet.sessionUID }),
    finalizeLap: async (_packet, state) => {
      engine.trimRunningStartPackets();
      if (persistCompleted) persisted.push({ offset: state.lapByteOffset, count: state.lapFrameCount });
      return persistCompleted;
    },
    finalizeIncompleteLap: async (_state: Readonly<OrdinalEngineState>) => undefined,
    finalizeStaleLap: async () => undefined,
    finalizeSession: async () => undefined,
  }, { bypassPacketRateFilter: true });
  return { engine, persisted };
}

function observe(engine: OrdinalDetectorEngine, offset: number, ordinal: number): void {
  engine.observeSourceRecord(offset, offset + 10, ordinal);
}

async function feed(engine: OrdinalDetectorEngine, values: Partial<TelemetryPacket>, offset: number, ordinal: number): Promise<void> {
  observe(engine, offset, ordinal);
  await engine.feed(telemetry(values), offset, ordinal);
}

test("GT7 pause never advances or starts a lap and a driving-seat restart starts a new session", async () => {
  const { engine, persisted } = engineFixture();
  const live = { gameId: "gt7" as const, IsRaceOn: 1, gt7: { sessionType: "time-trial" as const, driverAids: 0 } };
  const paused = { ...live, IsRaceOn: 0, LapNumber: 9, gt7: { ...live.gt7, paused: true as const } };
  expect(engine.shouldCheckpoint(telemetry(paused))).toBe(false);
  await feed(engine, paused, 100, 1);
  await feed(engine, { ...live, gt7: { ...live.gt7, provisionalDrivingSeat: true } }, 105, 2);
  expect(engine.state.session).toBeNull();
  await feed(engine, live, 110, 2);
  const sessionKey = engine.state.session?.sessionKey;
  const lapFrames = engine.state.lapBuffer.length;
  await feed(engine, paused, 120, 3);
  expect(engine.state.session?.sessionKey).toBe(sessionKey);
  expect(engine.state.lapNumber).toBe(1);
  expect(engine.state.lapBuffer).toHaveLength(lapFrames);
  await feed(engine, live, 130, 4);
  expect(engine.state.session?.sessionKey).toBe(sessionKey);
  expect(persisted).toHaveLength(0);
  await feed(engine, { ...live, gt7: { ...live.gt7, sessionRestarted: true } }, 140, 5);
  expect(engine.state.session?.sessionKey).not.toBe(sessionKey);
  expect(engine.state.lapBuffer).toHaveLength(1);
  expect(persisted).toHaveLength(0);
});


test("GT7 transient loading recovery invalidates only the interrupted lap, not the race", async () => {
  const { engine } = engineFixture();
  const live = { gameId: "gt7" as const, IsRaceOn: 1, gt7: { sessionType: "race" as const, driverAids: 0 } };
  await feed(engine, { ...live, LapNumber: 4 }, 100, 1);
  const session = engine.state.session?.sessionKey;
  await feed(engine, { ...live, LapNumber: 4, CurrentLap: 2, gt7: { ...live.gt7, transientLoadingRecovered: true } }, 110, 2);
  expect(engine.state.session?.sessionKey).toBe(session);
  expect(engine.state.lapIsValid).toBe(false);
  expect(engine.state.invalidReason).toBe("GT7 interrupted lap");
  await feed(engine, { ...live, LapNumber: 5, CurrentLap: 0, LastLap: 2 }, 120, 3);
  expect(engine.state.session?.sessionKey).toBe(session);
  expect(engine.state.lapIsValid).toBe(true);
});

test("GT7 chequered flag completes the final scheduled lap without opening another", async () => {
  const { engine, persisted } = engineFixture();
  const live = { gameId: "gt7" as const, IsRaceOn: 1, gt7: { sessionType: "race" as const, driverAids: 0 } };
  for (let i = 0; i < 60; i++) await feed(engine, { ...live, LapNumber: 5, CurrentLap: 1 + i / 2, DistanceTraveled: 100 + i * 20, TimestampMS: 1_000 + i * 500 }, 100 + i * 10, i + 1);
  await feed(engine, { ...live, LapNumber: 6, CurrentLap: 31, LastLap: 31, DistanceTraveled: 1300, TimestampMS: 31_000, gt7: { ...live.gt7, raceCompleted: true } }, 700, 61);
  expect(persisted).toHaveLength(1);
  expect(engine.state.lapBuffer).toHaveLength(0);
  expect(engine.state.lapNumber).toBe(-1);
  await engine.flushIncompleteLap();
  expect(persisted).toHaveLength(1);
});

describe("ordinal detector history baselines", () => {
  test("records initial fuel and tire baselines for first and new-session laps", async () => {
    const { engine } = engineFixture();
    await feed(engine, { Fuel: 100, TireWearFL: 0.9 }, 8_000, 80);
    for (let i = 1; i <= 31; i++) await feed(engine, { CurrentLap: 1 + i / 10, Fuel: 100 - i, TireWearFL: 0.9 - i / 100 }, 8_000 + i * 10, 80 + i);
    await feed(engine, { LapNumber: 2, CurrentLap: 0, Fuel: 68, TireWearFL: 0.58 }, 8_320, 112);
    expect(engine.state.fuelHistory.at(-1)).toMatchObject({ fuelStart: 100, fuelEnd: 69 });
    expect(engine.state.tireWearHistory.at(-1)?.start.fl).toBeCloseTo(0.9);
    expect(engine.state.tireWearHistory.at(-1)?.end.fl).toBeCloseTo(0.59);
  });
});
describe("ordinal detector nonfinite lap numbers", () => {
  test("defers lap ownership until the first finite lap number", async () => {
    const { engine } = engineFixture();
    await feed(engine, { LapNumber: Number.NaN, CurrentLap: 1 }, 1_000, 10);
    expect(engine.state.lapNumber).toBe(-1);
    expect(engine.state.lapBuffer).toHaveLength(0);

    await feed(engine, { LapNumber: 1, CurrentLap: 1 }, 1_010, 11);
    for (let index = 1; index <= 31; index++) {
      await feed(engine, { LapNumber: 1, CurrentLap: 1 + index / 10 }, 1_010 + index * 10, 11 + index);
    }
    await feed(engine, { LapNumber: 2, CurrentLap: 0 }, 1_330, 43);

    expect(engine.state.completedLapCount).toBe(1);
    expect(engine.state.lapBuffer[0]?.LapNumber).toBe(2);
    expect(engine.state.lapByteOffset).toBe(1_330);
  });

  test("ignores nonfinite lap numbers without poisoning the next valid transition", async () => {
    const { engine, persisted } = engineFixture();
    await feed(engine, { LapNumber: 1 }, 2_000, 20);
    for (let index = 1; index <= 31; index++) {
      await feed(engine, { LapNumber: 1, CurrentLap: 1 + index / 10 }, 2_000 + index * 10, 20 + index);
    }
    await feed(engine, { LapNumber: Number.NaN, CurrentLap: 0 }, 2_320, 52);
    expect(engine.state.lapNumber).toBe(1);

    await feed(engine, { LapNumber: 2, CurrentLap: 0 }, 2_330, 53);

    expect(engine.state.completedLapCount).toBe(1);
    expect(persisted).toEqual([{ offset: 2_000, count: 33 }]);
    expect(engine.state.lapBuffer[0]?.LapNumber).toBe(2);
  });
});


test("new ordinal session starts with isolated lap and telemetry baselines", async () => {
  let incompleteFinalizations = 0;
  const engine = new OrdinalDetectorEngine({
    now: () => 1_000,
    createSession: async packet => ({
      carId: "car", trackId: "track", gameId: packet.gameId, sessionUID: packet.sessionUID,
    }),
    finalizeLap: async () => false,
    finalizeIncompleteLap: async () => { incompleteFinalizations++; },
    finalizeStaleLap: async () => {},
    finalizeSession: async () => {},
  }, { bypassPacketRateFilter: true });
  await feed(engine, { sessionUID: "old", CurrentLap: 20, Fuel: 90 }, 7_000, 70);
  await feed(engine, { sessionUID: "new", LapNumber: 1, CurrentLap: 1, Fuel: 50, TireWearFL: 0.4 }, 7_010, 71);
  expect(incompleteFinalizations).toBe(1);
  expect(engine.state.lapNumber).toBe(1);
  expect(engine.state.lapBuffer).toHaveLength(1);
  expect(engine.state.lapBuffer[0]?.sessionUID).toBe("new");
  expect(engine.state.fuelAtLapStart).toBe(50);
  expect(engine.state.tireWearAtLapStart.fl).toBe(0.4);
});

describe("iRacing unresolved native timing ownership", () => {
  test("clips prior ownership at deferred boundary when session changes", async () => {
    const clampEnds: number[] = [];
    const transitions: DetectorOwnershipTransition[] = [];
    const prior: DetectorOwnershipTransition["state"] = {
      revision: 1, watermarkOffset: 10, nextWindowStartOffset: 10,
      windows: [{ revision: 1, lapNumber: 1, startOffset: 10, startOrdinal: 0, frameCount: 3, status: "provisional", trailingContextFrameCount: 0, bounded: true }],
    };
    const engine = new IRacingDetectorEngine({
      now: () => 1_000, feed: async () => {}, flushStaleLap: async () => {},
      finalizeCurrentSession: async () => {}, getOwnershipState: () => prior,
      observeSourceRecord: () => {}, clampCurrentLapOwnership: endOrdinal => { clampEnds.push(endOrdinal); },
    });
    engine.subscribeOwnership(item => transitions.push(item));
    engine.expectCompleteLapStart();
    await engine.feed(telemetry({ gameId: "iracing", sessionUID: "old", LapNumber: 1 }), 10, 0);
    await engine.feed(telemetry({ gameId: "iracing", sessionUID: "old", LapNumber: 2, LastLap: 0 }), 20, 1);
    engine.observeSourceRecord(30, 40, 2);
    await engine.feed(telemetry({ gameId: "iracing", sessionUID: "new", LapNumber: 1 }), 40, 3);
    engine.drainOwnershipTransitions();
    expect(clampEnds).toEqual([0]);
    expect(transitions.find(item => item.kind === "window-abandoned")?.window).toMatchObject({
      startOffset: 20, startOrdinal: 1, frameCount: 2,
    });
  });
  test("abandons unresolved telemetry window at capacity and keeps feeding", async () => {
    const fed: TelemetryPacket[] = [];
    const transitions: DetectorOwnershipTransition[] = [];
    const engine = new IRacingDetectorEngine({
      now: () => 1_000,
      feed: async packet => { fed.push(packet); },
      flushStaleLap: async () => {},
      finalizeCurrentSession: async () => {},
      observeSourceRecord: () => {},
    });
    engine.subscribeOwnership(transition => transitions.push(transition));
    engine.expectCompleteLapStart();
    await engine.feed(telemetry({ gameId: "iracing", sessionUID: "session", LapNumber: 1 }), 10, 0);
    await engine.feed(telemetry({ gameId: "iracing", sessionUID: "session", LapNumber: 2 }), 20, 1);
    for (let ordinal = 2; ordinal <= 1_200; ordinal++) {
      await engine.feed(telemetry({ gameId: "iracing", sessionUID: "session", LapNumber: 2 }), ordinal * 10, ordinal);
    }
    await engine.feed(telemetry({ gameId: "iracing", sessionUID: "session", LapNumber: 2 }), 12_010, 1_201);
    await engine.feed(telemetry({ gameId: "iracing", sessionUID: "session", LapNumber: 2 }), 12_020, 1_202);
    engine.drainOwnershipTransitions();

    expect(fed.map(packet => packet.TimestampMS)).toHaveLength(3);
    expect(transitions.filter(item => item.kind === "window-abandoned").map(item => item.window)).toMatchObject([
      { startOffset: 20, startOrdinal: 1, frameCount: 1_200, status: "incomplete" },
    ]);
  });
});
describe("ordinal ownership clamps", () => {
  test("clamps incomplete DB ownership before finalization while source ordinal continues", async () => {
    let finalizedCount = 0;
    const engine = new OrdinalDetectorEngine({
      now: () => 1_000,
      createSession: async () => ({ carId: "car", trackId: "track", gameId: "fm-2023" }),
      finalizeLap: async () => false,
      finalizeIncompleteLap: async state => { finalizedCount = state.lapFrameCount; },
      finalizeStaleLap: async () => {},
      finalizeSession: async () => {},
    }, { bypassPacketRateFilter: true });
    observe(engine, 10, 0);
    await engine.feed(telemetry({ CurrentLap: 10 }), 10, 0);
    observe(engine, 20, 1);
    observe(engine, 30, 2);
    engine.clampCurrentLapOwnership(0);
    await engine.finalizeIncompleteLap();
    expect(finalizedCount).toBe(1);
    observe(engine, 40, 3);
    expect(engine.state.currentRawByteOffset).toBe(40);
  });
});
describe("ordinal detector source ownership", () => {
  test("explicitly abandons a rejected completed window before starting the next lap", async () => {
    const { engine, persisted } = engineFixture(false);
    await feed(engine, {}, 1_000, 10);
    engine.drainOwnershipTransitions();
    observe(engine, 1_010, 11);
    observe(engine, 1_020, 12);
    await feed(engine, { LapNumber: 2, CurrentLap: 0 }, 1_030, 13);
    const transitions = engine.drainOwnershipTransitions();
    expect(persisted).toEqual([]);
    expect(transitions.filter((item) => item.kind === "window-abandoned").map((item) => item.window)).toMatchObject([
      { startOffset: 1_000, startOrdinal: 10, frameCount: 3, status: "incomplete" },
    ]);
    expect(transitions.some((item) => item.kind === "window-finalized")).toBe(false);
    expect(transitions.find((item) => item.kind === "window-start")?.window).toMatchObject({ startOffset: 1_030, startOrdinal: 13 });
  });

  test("short incomplete flush disposes its candidate explicitly", async () => {
    const { engine } = engineFixture();
    await feed(engine, { CurrentLap: 0.5 }, 2_000, 20);
    engine.drainOwnershipTransitions();
    await engine.flushIncompleteLap();
    const transitions = engine.drainOwnershipTransitions();
    expect(transitions.filter((item) => item.kind === "window-abandoned").map((item) => item.window)).toMatchObject([
      { startOffset: 2_000, startOrdinal: 20, frameCount: 1, status: "incomplete" },
    ]);
    expect(transitions.some((item) => item.kind === "final-incomplete")).toBe(false);
  });

  test("counts raw records observed between parsed frames but excludes next-lap trigger", async () => {
    const { engine, persisted } = engineFixture();
    const transitions: DetectorOwnershipTransition[] = [];
    engine.subscribeOwnership((transition) => transitions.push(transition));

    await feed(engine, {}, 1_000, 10);
    engine.drainOwnershipTransitions();
    engine.setBypassPacketRateFilter(false);
    await feed(engine, { CurrentLap: 1 }, 1_010, 11); // dropped by the production packet-rate guard
    observe(engine, 1_020, 12); // parser-null source record
    observe(engine, 1_030, 13);
    engine.setBypassPacketRateFilter(true);
    await feed(engine, { LapNumber: 2, CurrentLap: 0 }, 1_040, 14);
    engine.drainOwnershipTransitions();

    expect(persisted.at(-1)).toEqual({ offset: 1_000, count: 4 });
    expect(transitions.find((item) => item.kind === "window-finalized")?.window).toMatchObject({ startOrdinal: 10, frameCount: 4, status: "final" });
  });

  test("running-start trim preserves original source window ownership", async () => {
    const { engine, persisted } = engineFixture();
    const transitions: DetectorOwnershipTransition[] = [];
    engine.subscribeOwnership((transition) => transitions.push(transition));

    await feed(engine, { CurrentLap: 1 }, 2_000, 20);
    engine.drainOwnershipTransitions();
    await feed(engine, { CurrentLap: 6 }, 2_010, 21);
    await feed(engine, { CurrentLap: 0.2 }, 2_020, 22);
    await feed(engine, { CurrentLap: 1 }, 2_030, 23);
    await feed(engine, { CurrentLap: 2 }, 2_040, 24);
    await feed(engine, { CurrentLap: 3 }, 2_050, 25);
    await feed(engine, { LapNumber: 2, CurrentLap: 0 }, 2_060, 26);
    engine.drainOwnershipTransitions();

    expect(persisted.at(-1)).toEqual({ offset: 2_000, count: 6 });
    expect(transitions.find((item) => item.kind === "window-finalized")?.window).toMatchObject({ startOffset: 2_000, startOrdinal: 20, frameCount: 6 });
  });

  test("rebases active ownership ordinals across capture epoch rotation", async () => {
    const { engine, persisted } = engineFixture();
    const transitions: DetectorOwnershipTransition[] = [];
    engine.subscribeOwnership((transition) => transitions.push(transition));
    await feed(engine, {}, 5_000, 100);
    engine.setCurrentLapByteOffset(10, 0);
    engine.drainOwnershipTransitions();
    await feed(engine, { CurrentLap: 2 }, 20, 1);
    await feed(engine, { LapNumber: 2, CurrentLap: 0 }, 30, 2);
    engine.drainOwnershipTransitions();
    expect(persisted.at(-1)).toEqual({ offset: 10, count: 2 });
    expect(transitions.find((item) => item.kind === "window-start")?.window).toMatchObject({ startOffset: 10, startOrdinal: 0, frameCount: 1 });
    expect(transitions.find((item) => item.kind === "window-finalized")?.window).toMatchObject({ startOffset: 10, startOrdinal: 0, frameCount: 2 });
  });

  test("delays start publication until epoch offset repair and keeps snapshots provisional", async () => {
    const { engine } = engineFixture();
    await feed(engine, {}, 3_000, 30);
    engine.setCurrentLapByteOffset(3_100);
    const drained = engine.drainOwnershipTransitions();
    expect(drained.find((item) => item.kind === "window-start")?.window?.startOffset).toBe(3_100);
    engine.markProvisionalSnapshot();
    const snapshot = engine.drainOwnershipTransitions().find((item) => item.kind === "snapshot");
    expect(snapshot?.window).toMatchObject({ status: "provisional", startOffset: 3_100 });
  });

  test("emits bounded preparation-only candidates without adding ownership history", async () => {
    const { engine } = engineFixture();
    await feed(engine, { CurrentLap: 6 }, 4_000, 40);
    await feed(engine, { CurrentLap: 0.2 }, 4_010, 41);
    await feed(engine, { CurrentLap: 6 }, 4_020, 42);
    await feed(engine, { CurrentLap: 0.2 }, 4_030, 43);
    const transitions = engine.drainOwnershipTransitions();
    const candidates = transitions.filter((item) => item.kind === "candidate-start");
    expect(candidates).toHaveLength(2);
    expect(candidates.every((item) => item.window?.preparationOnly === true && item.window.frameCount === 0)).toBe(true);
    expect(engine.getOwnershipState().windows.length).toBeLessThanOrEqual(2);
    expect(engine.getOwnershipState().windows.some((item) => item.preparationOnly)).toBe(false);
  });
  test("abandons discarded ownership exactly once on lap rewind", async () => {
    const { engine } = engineFixture();
    await feed(engine, { LapNumber: 3, CurrentLap: 4 }, 3_000, 30);
    engine.drainOwnershipTransitions();
    await feed(engine, { LapNumber: 2, CurrentLap: 0 }, 3_010, 31);
    const transitions = engine.drainOwnershipTransitions();
    expect(transitions.filter((item) => item.kind === "window-abandoned")).toHaveLength(1);
    expect(transitions.find((item) => item.kind === "window-abandoned")?.window).toMatchObject({
      lapNumber: 3, startOffset: 3_000, startOrdinal: 30, status: "incomplete",
    });
    expect(transitions.some((item) => item.kind === "window-finalized")).toBe(false);
  });

  test("abandons discarded ownership exactly once on restart", async () => {
    const { engine } = engineFixture();
    for (let index = 0; index < 31; index++) {
      await feed(engine, { LapNumber: 3, CurrentLap: 6 + index, LastLap: 20 }, 4_000 + index * 10, 40 + index);
    }
    engine.drainOwnershipTransitions();
    await feed(engine, { LapNumber: 3, CurrentLap: 0, LastLap: 20 }, 4_310, 71);
    const transitions = engine.drainOwnershipTransitions();
    expect(transitions.filter((item) => item.kind === "window-abandoned")).toHaveLength(1);
    expect(transitions.find((item) => item.kind === "window-abandoned")?.window).toMatchObject({
      lapNumber: 3, startOffset: 4_000, startOrdinal: 40, status: "incomplete",
    });
    expect(transitions.some((item) => item.kind === "window-finalized")).toBe(false);
  });
  test("abandons ACC timer-reset ownership when lap, LastLap, and distance stay unchanged", async () => {
    const { engine } = engineFixture();
    for (let index = 0; index < 31; index++) {
      await feed(engine, { gameId: "acc", LapNumber: 10, CurrentLap: 10 + index / 10, LastLap: 0, DistanceTraveled: 1_000 + index }, 5_000 + index * 10, 50 + index);
    }
    engine.drainOwnershipTransitions();
    await feed(engine, { gameId: "acc", LapNumber: 10, CurrentLap: 0, LastLap: 0, DistanceTraveled: 1_031 }, 5_310, 81);
    const transitions = engine.drainOwnershipTransitions();
    expect(transitions.filter((item) => item.kind === "window-abandoned")).toHaveLength(1);
    expect(transitions.some((item) => item.kind === "window-finalized")).toBe(false);
  });
  test("never abandons an already completed window", async () => {
    const { engine } = engineFixture();
    await feed(engine, { LapNumber: 3, CurrentLap: 80 }, 6_000, 60);
    engine.drainOwnershipTransitions();
    await feed(engine, { LapNumber: 4, CurrentLap: 0, LastLap: 80 }, 6_010, 61);
    const transitions = engine.drainOwnershipTransitions();
    expect(transitions.some((item) => item.kind === "window-finalized")).toBe(true);
    expect(transitions.some((item) => item.kind === "window-abandoned")).toBe(false);
  });
});
