import { describe, expect, test } from "bun:test";
import { classifyPitCycleLap, forzaPitTransitionEvidence } from "@raceiq/analysis-core/racing/laps/pit-cycle";
import { StrategyBoundary, StrategyBoundaryTracker, strategyBoundaryReason, strategyBoundarySplits } from "@raceiq/race-strategy/server";
import { StrategyRebuild } from "@raceiq/race-strategy/server";
import type { LapCompleteEvent } from "@raceiq/game-sdk/lap-detection/types";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { initStrategyTestAdapters } from "../support/init";

initStrategyTestAdapters();

function iracing(onPitRoad: boolean): TelemetryPacket {
  return { gameId: "iracing", iracing: { onPitRoad } } as TelemetryPacket;
}

function f1(pitLaneTimerActive: number): TelemetryPacket {
  return { gameId: "f1-2025", f1: { pitLaneTimerActive } } as TelemetryPacket;
}

function kunos(pitStatus: "out" | "pit_lane" | "in_pit"): TelemetryPacket {
  return { gameId: "acc", acc: { pitStatus } } as TelemetryPacket;
}

function forza(overrides: Partial<TelemetryPacket>): TelemetryPacket {
  return {
    gameId: "fm-2023",
    LapNumber: 1,
    CurrentLap: 70,
    LastLap: 0,
    Fuel: 0.05,
    TireWearFL: 0.05,
    TireWearFR: 0.05,
    TireWearRL: 0.05,
    TireWearRR: 0.05,
    ...overrides,
  } as TelemetryPacket;
}

function pitSignalFrame(onPitRoad: boolean, fuel: number, timestamp: number, wear: number, distance: number, wheelWear: number[] = [wear, wear, wear, wear]): TelemetryPacket {
  return {
    gameId: "acc", LapNumber: 1, CurrentLap: 10, LastLap: 0, TimestampMS: timestamp, DistanceTraveled: distance, Fuel: fuel,
    TireWearFL: wheelWear[0], TireWearFR: wheelWear[1], TireWearRL: wheelWear[2], TireWearRR: wheelWear[3],
    acc: { pitStatus: onPitRoad ? "in_pit_lane" : "out" },
  } as TelemetryPacket;
}

function pitVisitFrames(startMs: number, startFuel: number): TelemetryPacket[] {
  let time = startMs;
  const next = () => (time += 100);
  const wear = [0.05, 0.05, 0.05, 0.05];
  const frames = [pitSignalFrame(false, startFuel, time, 0.05, 0, wear)];
  frames.push(pitSignalFrame(true, startFuel, next(), 0.05, 0, wear));
  for (let step = 1; step <= 20; step++) frames.push(pitSignalFrame(true, startFuel + step, next(), 0.05, 0, wear));
  for (let wheel = 0; wheel < 4; wheel++) {
    wear[wheel] = 0;
    frames.push(pitSignalFrame(true, startFuel + 20, next(), 0.05, 0, wear));
  }
  frames.push(pitSignalFrame(false, startFuel + 20, next(), 0.05, 0, wear));
  frames.push(pitSignalFrame(false, startFuel + 19.9, next(), 0.05, 1, wear));
  return frames;
}

describe("strategy boundary state", () => {
  test("keeps quantized refuel increments together until driving separates a later service", () => {
    const tracker = new StrategyBoundaryTracker();
    const packet = (fuel: number, distance = 100, lap = 1) => forza({ Fuel: fuel, DistanceTraveled: distance, LapNumber: lap });

    expect(tracker.observe(packet(0.05), packet(0.06)) & StrategyBoundary.Fuel).toBeTruthy();
    expect(tracker.observe(packet(0.06), packet(0.06)) & StrategyBoundary.Fuel).toBe(0);
    expect(tracker.observe(packet(0.06), packet(0.07)) & StrategyBoundary.Fuel).toBe(0);
    expect(tracker.observe(packet(0.07), packet(0.07)) & StrategyBoundary.Fuel).toBe(0);
    expect(tracker.observe(packet(0.07), packet(0.08)) & StrategyBoundary.Fuel).toBe(0);
    expect(tracker.observe(packet(0.08), packet(0.08, 101)) & StrategyBoundary.Fuel).toBe(0);
    expect(tracker.observe(packet(0.08, 101), packet(0.09, 101)) & StrategyBoundary.Fuel).toBeTruthy();
  });

  test("emits one boundary per pit visit, on exit, and starts clean for the next visit", () => {
    const tracker = new StrategyBoundaryTracker();
    const packet = (pitStatus: "out" | "pit_lane" | "in_pit", fuel: number) => ({ ...forza({ gameId: "acc", Fuel: fuel }), acc: { pitStatus } }) as TelemetryPacket;

    expect(tracker.observe(packet("out", 0.05), packet("pit_lane", 0.05))).toBe(0);
    expect(tracker.observe(packet("pit_lane", 0.05), packet("in_pit", 0.08))).toBe(0);
    expect(tracker.observe(packet("in_pit", 0.08), packet("out", 0.08)) & StrategyBoundary.Pit).toBeTruthy();
    expect(tracker.observe(packet("out", 0.08), packet("pit_lane", 0.08))).toBe(0);
  });

  test("pit-signal visit with wheels swapped on separate frames yields one exit boundary", () => {
    const tracker = new StrategyBoundaryTracker();
    const frames = pitVisitFrames(0, 10);
    const boundaries = frames.slice(1).map((frame, index) => tracker.observe(frames[index], frame));
    const nonZero = boundaries.filter((boundary) => boundary !== 0);

    expect(nonZero).toHaveLength(1);
    expect(boundaries.at(-2)).toBe(nonZero[0]);
    expect(nonZero[0] & StrategyBoundary.Pit).toBeTruthy();
    expect(nonZero[0] & StrategyBoundary.Tires).toBeTruthy();
    expect(strategyBoundaryReason(nonZero[0])).toBe("tire-replacement");
  });

  test("two separate pit visits yield two boundaries", () => {
    const tracker = new StrategyBoundaryTracker();
    const frames = [...pitVisitFrames(0, 10), ...pitVisitFrames(3_000, 10)];
    const boundaries = frames.slice(1).map((frame, index) => tracker.observe(frames[index], frame));

    expect(boundaries.filter((boundary) => boundary !== 0)).toHaveLength(2);
  });

  test("litre game ignores 6 mL jitter on track but flags a 1 L refill", () => {
    const tracker = new StrategyBoundaryTracker();
    const frame = (fuel: number, index: number) => pitSignalFrame(false, fuel, index * 100, 0.05, index);
    const fuels = [10, 10.006, 10, 10.006, 10, 10.006];
    const frames = fuels.map(frame);
    const jitter = frames.slice(1).map((next, index) => tracker.observe(frames[index], next));

    expect(jitter.every((boundary) => boundary === 0)).toBe(true);
    expect(tracker.observe(frames.at(-1)!, frame(11, fuels.length)) & StrategyBoundary.Fuel).toBeTruthy();
  });

  test("source gap inside the pit fires immediately", () => {
    const tracker = new StrategyBoundaryTracker();
    const entered = pitSignalFrame(true, 10, 0, 0.05, 0);
    const gap = pitSignalFrame(true, 10, 10_000, 0.05, 1);

    expect(tracker.observe(entered, gap) & StrategyBoundary.Gap).toBeTruthy();
  });

  test("live interruptions, skipped laps and backward counters remain boundaries", () => {
    const tracker = new StrategyBoundaryTracker();
    const onTrack = (fuel: number, timestamp: number, wear = 0.05) => forza({ Fuel: fuel, TimestampMS: timestamp, TireWearFL: wear, TireWearFR: wear, TireWearRL: wear, TireWearRR: wear });

    const start = onTrack(0.05, 1_000);
    expect(tracker.observe(start, onTrack(0.05, 9_000))).toBe(StrategyBoundary.Gap);
    expect(tracker.observe(start, onTrack(0.05, 121_000))).toBe(StrategyBoundary.Gap);
    for (const LapNumber of [0, 4]) {
      expect(tracker.observe(start, { ...start, LapNumber })).toBe(StrategyBoundary.Gap);
    }

    // The same gap alongside a tire replacement is still a boundary.
    const boundary = tracker.observe(onTrack(0.05, 9_000), onTrack(0.05, 17_000, 0.01));
    expect(boundary & StrategyBoundary.Gap).toBeTruthy();
    expect(boundary & StrategyBoundary.Tires).toBeTruthy();
  });

  test("keeps tire replacement independent and clears service marker on reset", () => {
    const tracker = new StrategyBoundaryTracker();
    const packet = (fuel: number, wear = 0.05) => forza({ Fuel: fuel, TireWearFL: wear });

    tracker.observe(packet(0.05), packet(0.06));
    expect(tracker.observe(packet(0.06), packet(0.07, 0.01)) & StrategyBoundary.Tires).toBeTruthy();
    tracker.reset();
    expect(tracker.observe(packet(0.07), packet(0.08)) & StrategyBoundary.Fuel).toBeTruthy();
  });
  test("net travel separates slow stops without summing stationary jitter", () => {
    for (const moving of [false, true]) {
      const tracker = new StrategyBoundaryTracker();
      const packet = (distance: number, fuel: number) => forza({ DistanceTraveled: distance, Fuel: fuel });
      let last = packet(100, 0.06);
      expect(tracker.observe(packet(100, 0.05), last)).toBe(StrategyBoundary.Fuel);
      for (let i = 1; i <= 100; i++) {
        const next = packet(100 + (moving ? i * 0.05 : (i % 2) * 0.002), 0.06);
        expect(tracker.observe(last, next)).toBe(0);
        last = next;
      }
      expect(tracker.observe(last, packet(last.DistanceTraveled, 0.07))).toBe(moving ? StrategyBoundary.Fuel : 0);
    }
  });

  test("Forza tire swap then refill on separate stationary frames splits the stint once", () => {
    const tracker = new StrategyBoundaryTracker();
    const packet = (fuel: number, wear: number, distance = 100) => forza({ Fuel: fuel, TireWearFL: wear, DistanceTraveled: distance });

    const tires = tracker.observe(packet(0.05, 0.05), packet(0.05, 0.01));
    const fuel = tracker.observe(packet(0.05, 0.01), packet(0.06, 0.01));
    const nextStop = [tracker.observe(packet(0.06, 0.01), packet(0.05, 0.01, 101)), tracker.observe(packet(0.05, 0.01, 101), packet(0.06, 0.01, 101))];

    expect(tires & StrategyBoundary.Tires).toBeTruthy();
    expect(strategyBoundarySplits(tires)).toBe(true);
    expect(fuel & StrategyBoundary.Fuel).toBeTruthy();
    expect(strategyBoundarySplits(fuel)).toBe(false);
    expect(strategyBoundarySplits(nextStop[1])).toBe(true);
  });
  test("keeps configuration and timebase boundaries while refueling is coalesced", () => {
    const tracker = new StrategyBoundaryTracker();
    const before = forza({ Fuel: 0.05, TimestampMS: 10_000 });
    tracker.observe(before, forza({ Fuel: 0.06, TimestampMS: 11_000 }));

    expect(tracker.observe(forza({ Fuel: 0.06, TimestampMS: 11_000 }), forza({ Fuel: 0.07, TimestampMS: 12_000, carId: "other" })) & StrategyBoundary.Configuration).toBeTruthy();
    expect(tracker.observe(forza({ Fuel: 0.07, TimestampMS: 12_000 }), forza({ Fuel: 0.08, TimestampMS: 1_000 })) & StrategyBoundary.Rewind).toBeTruthy();
  });

});

describe("StrategyRebuild segment breaks", () => {
  test("does not carry an abandoned crossed lap into same-number lap in next segment", () => {
    const rebuild = new StrategyRebuild(1, "local-player", "2025-01-01T00:00:00.000Z");
    const packet = (fuel: number, timestamp: number, distance: number) => forza({
      LapNumber: 1, Fuel: fuel, TimestampMS: timestamp, DistanceTraveled: distance, CurrentLap: distance / 1000,
    });
    rebuild.observe(packet(0.05, 1_000, 1_000));
    rebuild.observe(packet(0.07, 2_000, 2_000));
    rebuild.breakSegment();

    const first = packet(0.05, 3_000, 3_000);
    const last = packet(0.03, 4_000, 4_000);
    rebuild.observe(first);
    rebuild.prepare({ lapNumber: 1, packets: [first, last], lapDistStart: 0, lapTime: 70, isValid: true, classification: "pace", sectors: null } satisfies LapCompleteEvent);

    expect(rebuild.summaries().at(-1)?.fuel.eligibleLaps).toBe(1);
    expect(rebuild.summaries().at(-1)?.fuel.value).toBeCloseTo(0.02, 4);
  });
});

describe("classifyPitCycleLap", () => {
  test("classifies iRacing pit entry and exit laps", () => {
    expect(classifyPitCycleLap([iracing(false), iracing(true)])).toBe("inlap");
    expect(classifyPitCycleLap([iracing(true), iracing(false)])).toBe("outlap");
  });

  test("classifies F1 pit entry and exit laps", () => {
    expect(classifyPitCycleLap([f1(0), f1(1)])).toBe("inlap");
    expect(classifyPitCycleLap([f1(1), f1(0)])).toBe("outlap");
  });

  test("preserves Kunos pit-cycle behavior", () => {
    expect(classifyPitCycleLap([kunos("out"), kunos("pit_lane")])).toBe("inlap");
    expect(classifyPitCycleLap([kunos("in_pit"), kunos("out")])).toBe("outlap");
    expect(classifyPitCycleLap([kunos("in_pit"), kunos("pit_lane")])).toBe("pit lap");
  });

  test("leaves Forza unclassified because its catalog has no pit-state source", () => {
    expect(classifyPitCycleLap([{ gameId: "fm-2023" } as TelemetryPacket])).toBeNull();
  });
});

describe("forzaPitTransitionEvidence", () => {
  test("uses timing gap with optional fuel and tire-service reinforcement", () => {
    const evidence = forzaPitTransitionEvidence(
      forza({ LapNumber: 1, CurrentLap: 70, Fuel: 0.04 }),
      forza({
        LapNumber: 2,
        CurrentLap: 6,
        LastLap: 99,
        Fuel: 0.13,
        TireWearFL: 0.001,
        TireWearFR: 0.001,
        TireWearRL: 0.001,
        TireWearRR: 0.001,
      }),
    );

    expect(evidence).toEqual({
      detected: true,
      raceOffObserved: false,
      timingGap: true,
      fuelIncreased: true,
      tireWearRefreshed: true,
    });
  });

  test("race-off marker detects a pit transition when service channels are unavailable", () => {
    const evidence = forzaPitTransitionEvidence(
      forza({ TireWearFL: -1, TireWearFR: -1, TireWearRL: -1, TireWearRR: -1 }),
      forza({
        LapNumber: 2,
        CurrentLap: 0.1,
        LastLap: 70.1,
        TireWearFL: -1,
        TireWearFR: -1,
        TireWearRL: -1,
        TireWearRR: -1,
      }),
      true,
    );

    expect(evidence.detected).toBe(true);
    expect(evidence.fuelIncreased).toBe(false);
    expect(evidence.tireWearRefreshed).toBe(false);
  });

  test("ordinary lap rollover is not a pit transition", () => {
    const evidence = forzaPitTransitionEvidence(
      forza({ LapNumber: 1, CurrentLap: 70 }),
      forza({ LapNumber: 2, CurrentLap: 0.1, LastLap: 70.1, Fuel: 0.049 }),
    );

    expect(evidence.detected).toBe(false);
  });
});
