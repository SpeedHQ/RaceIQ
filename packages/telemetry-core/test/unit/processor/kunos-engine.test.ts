import { describe, expect, test } from "bun:test";
import { packet } from "../../support/resolver";
import { KunosDetectorEngine, type KunosLapCapture } from "../../../src/processor/kunos-engine";
import { kunosCrossesLine } from "../../../src/processor/kunos-policy";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

function engine() {
  const laps: KunosLapCapture[] = [];
  const detector = new KunosDetectorEngine({
    createSession: async () => {}, backfillSessionIdentifiers: () => {}, isPitOnly: () => false,
    emitLap: async (capture) => { laps.push(capture); },
  });
  return { detector, laps };
}

// ACC Brands Hatch capture: the clock resets at the line, but LastLap only
// reports the completed 91.975 s lap after the next frames.
async function driveToLine(detector: KunosDetectorEngine): Promise<void> {
  for (let clock = 0; clock < 91.9; clock += 1) await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: clock, LastLap: 0 }));
  await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: 91.947, LastLap: 0 }));
  await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: 0, LastLap: 0 }));
}

describe("Kunos completed lap time", () => {
  test("waits for the game to report a lap time published after the clock reset", async () => {
    const { detector, laps } = engine();
    await driveToLine(detector);
    await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: 0, LastLap: 0 }));
    expect(laps).toHaveLength(0);
    await detector.feed(packet("acc", { LapNumber: 2, CurrentLap: 0.34, LastLap: 91.975 }));
    expect(laps.map(lap => [lap.lapNumber, lap.lapTime])).toEqual([[1, 91.975]]);
  });

  test("falls back to the lap clock when no lap time is reported", async () => {
    const { detector, laps } = engine();
    await driveToLine(detector);
    await detector.feed(packet("acc", { LapNumber: 2, CurrentLap: 4.9, LastLap: 0 }));
    expect(laps).toHaveLength(0);
    await detector.feed(packet("acc", { LapNumber: 2, CurrentLap: 5, LastLap: 0 }));
    expect(laps.map(lap => lap.lapTime)).toEqual([91.947]);
  });

  test("ending the session delivers a lap still waiting for its time", async () => {
    const { detector, laps } = engine();
    await driveToLine(detector);
    await detector.finalize();
    expect(laps.map(lap => [lap.lapNumber, lap.lapTime, lap.silent])).toEqual([[1, 91.947, false]]);
  });
});

describe("Kunos line crossing", () => {
  // AC EVO Brands Hatch capture: track position wraps one frame before the lap clock
  // resets, and the 92.421 s lap time arrives with the reset.
  async function crossLine(lineClock: number) {
    const { detector, laps } = engine();
    const frames: Array<[clock: number, lastLap: number, position: number]> = [];
    for (let clock = 0; clock < 92; clock += 1) frames.push([clock, 0, clock / 92.421]);
    frames.push([92.420, 0, 0.9999], [92.446, 0, 0.0003], [0.052, lineClock, 0.0006]);
    for (let clock = 0.307; clock < 3; clock += 0.25) frames.push([clock, lineClock, clock / 92.421]);
    for (const [ordinal, [clock, lastLap, position]] of frames.entries()) {
      const frame = packet("ac-evo", { LapNumber: lastLap ? 2 : 1, CurrentLap: clock, LastLap: lastLap, acc: { acEvo: { normalizedCarPosition: position } } as never });
      await detector.feed(frame, ordinal * 100, ordinal);
    }
    await detector.finalize();
    return laps;
  }

  test("frames past the line open the next lap", async () => {
    const [completed, next] = await crossLine(92.421);
    expect(completed!.lapTime).toBe(92.421);
    expect(completed!.frameCount).toBe(93);
    expect(completed!.packets.slice(-2).map(frame => frame.CurrentLap)).toEqual([92.420, 0.052]);
    expect(next!.byteOffset).toBe(9_300);
    expect(next!.packets.slice(0, 3).map(frame => frame.CurrentLap)).toEqual([92.446, 0.052, 0.307]);
    expect(completed!.nextLapStart).toBe(next!.packets[0]);
  });

  test("a capture ending between the crossing and the clock reset interpolates the lap time at the line", async () => {
    const { detector, laps } = engine();
    const frames: Array<[clock: number, position: number]> = [];
    for (let clock = 0; clock < 92; clock += 1) frames.push([clock, clock / 92.421]);
    frames.push([92.420, 0.9999], [92.446, 0.0003]);
    for (const [ordinal, [clock, position]] of frames.entries()) {
      await detector.feed(packet("ac-evo", { LapNumber: 1, CurrentLap: clock, LastLap: 0, acc: { acEvo: { normalizedCarPosition: position } } as never }), ordinal * 100, ordinal);
    }
    await detector.finalize();
    const [completed] = laps;
    expect(completed!.silent).toBe(false);
    expect(completed!.lapTime).toBeCloseTo(92.420 + 0.026 * 0.0001 / 0.0004, 3);
    expect(completed!.lapTime).toBeGreaterThan(92.420);
    expect(completed!.lapTime).toBeLessThan(92.446);
  });

  test("a crossing the lap clock does not confirm stays with the completed lap", async () => {
    const [completed, next] = await crossLine(92.5);
    expect(completed!.frameCount).toBe(94);
    expect(next!.packets.slice(0, 2).map(frame => frame.CurrentLap)).toEqual([0.052, 0.307]);
  });

  test("the live capture starts the next lap at the crossing frame", async () => {
    const { detector } = engine();
    const starts: string[] = [];
    const frames: Array<[clock: number, lastLap: number, position: number]> = [];
    for (let clock = 0; clock < 92; clock += 1) frames.push([clock, 0, clock / 92.421]);
    frames.push([92.420, 0, 0.9999], [92.446, 0, 0.0003], [0.052, 92.421, 0.0006], [0.307, 92.421, 0.004]);
    for (const [ordinal, [clock, lastLap, position]] of frames.entries()) {
      const frame = packet("ac-evo", { LapNumber: lastLap ? 2 : 1, CurrentLap: clock, LastLap: lastLap, acc: { acEvo: { normalizedCarPosition: position } } as never });
      detector.observeSourceRecord(ordinal * 100, ordinal * 100 + 100, ordinal);
      detector.shouldCheckpoint(frame);
      await detector.feed(frame, ordinal * 100, ordinal);
      for (const { kind, window } of detector.drainOwnershipTransitions()) {
        if (kind === "candidate-start" || kind === "window-start") starts.push(`${kind}@${window!.startOrdinal}`);
      }
    }
    // The reset frame must not replace the crossing candidate the new lap promotes.
    expect(starts.slice(-2)).toEqual(["candidate-start@93", "window-start@93"]);
  });
});

describe("Kunos reported lap time", () => {
  test("a reported time equal to the previous lap's to the millisecond settles on the lap counter, not after the wait", async () => {
    const { detector, laps } = engine();
    for (let clock = 0; clock < 91.9; clock += 1) await detector.feed(packet("acc", { LapNumber: 2, CurrentLap: clock, LastLap: 91.975 }));
    await detector.feed(packet("acc", { LapNumber: 2, CurrentLap: 91.947, LastLap: 91.975 }));
    await detector.feed(packet("acc", { LapNumber: 2, CurrentLap: 0, LastLap: 91.975 }));
    await detector.feed(packet("acc", { LapNumber: 2, CurrentLap: 0.1, LastLap: 91.975 }));
    expect(laps).toHaveLength(0);
    await detector.feed(packet("acc", { LapNumber: 3, CurrentLap: 0.34, LastLap: 91.975 }));
    expect(laps.map(lap => [lap.lapNumber, lap.lapTime])).toEqual([[2, 91.975]]);
  });

  test("the wait for a reported time runs on frame time, so a stuck lap clock cannot hold the lap", async () => {
    const { detector, laps } = engine();
    for (let clock = 0; clock < 91.9; clock += 1) await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: clock, LastLap: 0 }));
    await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: 91.947, LastLap: 0 }));
    await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: 0, LastLap: 0, TimestampMS: 100_000 }));
    for (const seconds of [1, 2, 3, 4]) {
      await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: 0, LastLap: 0, TimestampMS: 100_000 + seconds * 1_000 }));
    }
    expect(laps).toHaveLength(0);
    await detector.feed(packet("acc", { LapNumber: 1, CurrentLap: 0, LastLap: 0, TimestampMS: 105_000 }));
    expect(laps.map(lap => lap.lapTime)).toEqual([91.947]);
  });
});

describe("Kunos line crossing evidence", () => {
  function evoFrame(clock: number, position: number, values: Partial<TelemetryPacket> = {}): TelemetryPacket {
    return packet("ac-evo", { LapNumber: 1, CurrentLap: clock, LastLap: 0, acc: { acEvo: { normalizedCarPosition: position } } as never, ...values });
  }
  async function feedAll(detector: KunosDetectorEngine, frames: TelemetryPacket[]) {
    for (const [ordinal, frame] of frames.entries()) await detector.feed(frame, ordinal * 100, ordinal);
  }

  test("a lap time reported a frame after the clock reset still leaves the frames past the line with the next lap", async () => {
    const { detector, laps } = engine();
    const frames: TelemetryPacket[] = [];
    for (let clock = 0; clock < 92; clock += 1) frames.push(evoFrame(clock, clock / 92.421));
    frames.push(evoFrame(92.420, 0.9999), evoFrame(92.446, 0.0003), evoFrame(0.052, 0.0006));
    frames.push(evoFrame(0.307, 0.004, { LapNumber: 2, LastLap: 92.421 }));
    for (let clock = 0.557; clock < 3; clock += 0.25) frames.push(evoFrame(clock, clock / 92.421, { LapNumber: 2, LastLap: 92.421 }));
    await feedAll(detector, frames);
    await detector.finalize();
    const [completed, next] = laps;
    expect(completed!.lapTime).toBe(92.421);
    expect(completed!.frameCount).toBe(93);
    expect(next!.byteOffset).toBe(9_300);
    expect(next!.packets.slice(0, 2).map(frame => frame.CurrentLap)).toEqual([92.446, 0.052]);
  });

  test("a capture ending right after a wrap on a clock too short for a lap does not save a completed lap", async () => {
    const { detector, laps } = engine();
    const frames: TelemetryPacket[] = [];
    for (let clock = 0; clock < 20; clock += 1) frames.push(evoFrame(clock, 0.5 + clock * 0.02));
    frames.push(evoFrame(20, 0.9999), evoFrame(20.1, 0.0003));
    await feedAll(detector, frames);
    await detector.finalize();
    expect(laps.map(lap => lap.silent)).toEqual([true]);
  });

  test("a teleport that lands past the line is not a line crossing", async () => {
    expect(kunosCrossesLine(evoFrame(92.420, 0.9999), evoFrame(92.446, 0.0003))).toBe(true);
    expect(kunosCrossesLine(evoFrame(40, 0.95), evoFrame(40.1, 0.05))).toBe(false);
    expect(kunosCrossesLine(evoFrame(92.420, 0.9999), evoFrame(3, 0.0003))).toBe(false);

    const { detector, laps } = engine();
    const frames: TelemetryPacket[] = [];
    for (let clock = 0; clock < 40; clock += 1) frames.push(evoFrame(clock, clock / 92.421));
    frames.push(evoFrame(40, 0.95), evoFrame(40.1, 0.05), evoFrame(40.2, 0.051));
    await feedAll(detector, frames);
    await detector.finalize();
    expect(laps.map(lap => lap.silent)).toEqual([true]);
  });

  test("a capture opening seconds past the line does not treat its first frame as a crossing", async () => {
    const { detector } = engine();
    const candidates: number[] = [];
    const frames = [evoFrame(6, 0.05), evoFrame(6.1, 0.0501), evoFrame(0.5, 0.0502, { LapNumber: 2, LastLap: 30 })];
    for (const [ordinal, frame] of frames.entries()) {
      detector.observeSourceRecord(ordinal * 100, ordinal * 100 + 100, ordinal);
      detector.shouldCheckpoint(frame);
      await detector.feed(frame, ordinal * 100, ordinal);
      for (const { kind, window } of detector.drainOwnershipTransitions()) {
        if (kind === "candidate-start") candidates.push(window!.startOrdinal!);
      }
    }
    expect(candidates).toEqual([2]);
  });
});

describe("AC Evo race opener", () => {
  test("the opening lap closes at the line although its lap clock only starts just before it", async () => {
    const { detector, laps } = engine();
    const feed = (LapNumber: number, CurrentLap: number, LastLap: number) => detector.feed(packet("ac-evo", { LapNumber, CurrentLap, LastLap }));
    for (let frame = 0; frame < 50; frame += 1) await feed(1, 0, 0);
    for (const clock of [0.5, 1.5, 2.3]) await feed(1, clock, 0);
    await feed(2, 0.1, 170.616);
    for (let clock = 1; clock < 146; clock += 1) await feed(2, clock, 170.616);
    await feed(3, 0.1, 146.442);
    expect(laps.map((lap) => [lap.lapNumber, lap.lapTime])).toEqual([[1, 170.616], [2, 146.442]]);
  });
});

describe("Kunos open-route ownership", () => {
  test("frames buffered before the route is recognised leave no window open when the session ends", async () => {
    let openRoute = false;
    const detector = new KunosDetectorEngine({
      createSession: async () => {}, backfillSessionIdentifiers: () => {}, isPitOnly: () => false,
      isOpenRoute: () => openRoute, isRoadNetwork: () => false,
      emitLap: async () => {},
    });
    const open = new Map<number, string>();
    let ordinal = 0;
    const feed = async (fields: Partial<TelemetryPacket>) => {
      detector.observeSourceRecord(ordinal * 100, ordinal * 100 + 100, ordinal);
      await detector.feed(packet("ac-evo", { LapNumber: 0, LastLap: 0, IsRaceOn: 1, acc: { isValidLap: true } as never, ...fields }), ordinal * 100, ordinal);
      ordinal++;
      for (const { kind, window } of detector.drainOwnershipTransitions()) {
        if (!window || window.startOffset === null) continue;
        if (kind === "window-start") open.set(window.startOffset, kind);
        if (kind === "window-finalized" || kind === "final-incomplete" || kind === "window-abandoned") open.delete(window.startOffset);
      }
    };
    for (let index = 0; index < 5; index++) await feed({ CurrentLap: 0 });
    openRoute = true;
    for (let index = 0; index < 20; index++) await feed({ CurrentLap: index * 0.5, DistanceTraveled: index * 10 });
    await detector.finalize();
    for (const { kind, window } of detector.drainOwnershipTransitions()) {
      if (window && (kind === "window-finalized" || kind === "final-incomplete" || kind === "window-abandoned")) open.delete(window.startOffset!);
    }
    expect([...open.keys()]).toEqual([]);
  });
});

describe("Kunos open-route runs", () => {
  function openRouteRun() {
    const laps: KunosLapCapture[] = [];
    let finished = false;
    let offset = 0;
    const detector = new KunosDetectorEngine({
      createSession: async () => {}, backfillSessionIdentifiers: () => {}, isPitOnly: () => false,
      isOpenRoute: () => true, openRouteFinished: () => finished,
      emitLap: async (capture) => { laps.push(capture); },
    });
    const feed = async (CurrentLap: number, DistanceTraveled: number, fields: Partial<TelemetryPacket> = {}) => {
      await detector.feed(packet("ac-evo", { LapNumber: 1, LastLap: 0, IsRaceOn: 1, acc: { isValidLap: true } as never, CurrentLap, DistanceTraveled, ...fields }), offset);
      offset += 100;
    };
    return { detector, laps, feed, finish: () => { finished = true; } };
  }

  test("a car reset and a restart each abort the run without the frame that revealed them", async () => {
    const { detector, laps, feed } = openRouteRun();
    await feed(0, 0);
    await feed(5, 50);
    await feed(10, 200);
    await feed(11, 20);
    await feed(0, 20);
    await feed(3, 50);
    await feed(0, 50);
    expect(laps.map(({ lapNumber, lapTime, invalidReason, byteOffset, frameCount, packets }) => ({ lapNumber, lapTime, invalidReason, byteOffset, frameCount, packets: packets.length }))).toEqual([
      { lapNumber: 1, lapTime: 10, invalidReason: "car reset", byteOffset: 0, frameCount: 3, packets: 3 },
      { lapNumber: 2, lapTime: 3, invalidReason: "restarted", byteOffset: 400, frameCount: 2, packets: 2 },
    ]);
    // The game still says lap 1.
    expect(detector.openLapNumber).toBe(3);
  });

  test("a run whose lap counter advances waits for the reported time", async () => {
    const { laps, feed } = openRouteRun();
    await feed(0, 0);
    await feed(5, 50);
    await feed(10, 100);
    await feed(10.5, 105, { LapNumber: 2 });
    await feed(10.6, 106, { LapNumber: 2 });
    expect(laps).toEqual([]);
    await feed(1, 107, { LapNumber: 2, LastLap: 10.2 });
    expect(laps.map(({ lapTime, invalidReason, packets }) => ({ lapTime, invalidReason, clocks: packets.map((item) => item.CurrentLap) }))).toEqual([
      { lapTime: 10.2, invalidReason: undefined, clocks: [0, 5, 10, 10.5, 1] },
    ]);
  });

  test("a run the game marks finished closes on the peak timer", async () => {
    const { laps, feed, finish } = openRouteRun();
    await feed(0, 0);
    await feed(5, 50);
    await feed(10, 100);
    finish();
    await feed(10, 100);
    expect(laps.map(({ lapTime, trigger, packets }) => ({ lapTime, trigger, packets: packets.length }))).toEqual([{ lapTime: 10, trigger: undefined, packets: 3 }]);
  });
});
