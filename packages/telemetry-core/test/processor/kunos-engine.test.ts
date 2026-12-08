import { describe, expect, test } from "bun:test";
import { packet } from "../support-resolver";
import { KunosDetectorEngine, type KunosLapCapture } from "../../src/processor/kunos-engine";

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
