import { describe, expect, test } from "bun:test";
import { frameDynamics, summariseCornerDynamics, type CornerDynamicsInput } from "@raceiq/analysis-core/racing/analysis/live-dynamics";
import { accAdapter } from "@raceiq/game-acc-metadata/index";
import { forzaAdapter } from "@raceiq/game-fm-2023-metadata/index";
import { registerGame } from "@raceiq/shared/games/registry";
import type { EngineerDynamics } from "@raceiq/shared/racing/live/engineer-questions";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import { FRAME_MS, readTestFrame, testLap, testPacket, type TestFrame } from "../../support/live-dynamics";

registerGame(accAdapter);
registerGame(forzaAdapter);

const UNDERSTEER = [0.15, 0.15, 0.05, 0.05] as [number, number, number, number];
const OVERSTEER = [0.05, 0.05, 0.15, 0.15] as [number, number, number, number];
const corner = (name: string, number: number, startFrac: number, endFrac: number): NamedSegment => ({ type: "corner", name, number, startFrac, endFrac });
const RIVAGE = corner("Rivage", 1, 0.2, 0.4);

function cornerLap(phases: { entry?: Partial<TestFrame>; middle?: Partial<TestFrame>; exit?: Partial<TestFrame> } = {}, fraction = 0.3): TestFrame[] {
  return [
    { fraction: fraction - 0.15, count: 5, lateralG: 0, throttle: 255 },
    { fraction, count: 30, brake: 200, ...phases.entry },
    { fraction, count: 30, ...phases.middle },
    { fraction, count: 30, throttle: 200, ...phases.exit },
    { fraction: fraction + 0.15, count: 5, lateralG: 0, throttle: 255 },
  ];
}

function summarise(input: Partial<CornerDynamicsInput> & Pick<CornerDynamicsInput, "laps">): EngineerDynamics {
  const result = summariseCornerDynamics({ gameId: "acc", segments: [RIVAGE], readFrame: (packet) => readTestFrame(packet), ...input });
  if (result.status !== "ok") throw new Error(`Expected ok, got ${JSON.stringify(result)}`);
  return result.data;
}

function phase(data: EngineerDynamics, name: "entry" | "middle" | "exit") {
  const found = data.corners.find((entry) => entry.phase === name);
  if (!found) throw new Error(`No ${name} phase`);
  return found;
}

describe("summariseCornerDynamics", () => {
  test("keeps entry understeer and exit oversteer separate", () => {
    const frames = cornerLap({ entry: { slipAngles: UNDERSTEER }, exit: { slipAngles: OVERSTEER, extraYaw: 0.2 } });
    const data = summarise({ laps: [testLap(4, frames), testLap(5, frames)] });

    expect(phase(data, "entry")).toMatchObject({ section: "Rivage (1)", lapsMeasured: 2, lapsWithImbalance: 2, understeerShare: 1, oversteerShare: 0 });
    expect(phase(data, "middle")).toMatchObject({ lapsWithImbalance: 0, understeerShare: 0, oversteerShare: 0, severity: 0 });
    expect(phase(data, "exit")).toMatchObject({ lapsWithImbalance: 2, understeerShare: 0, oversteerShare: 1 });
    expect(data.events).toEqual([]);
  });

  test("counts straight-line wheelspin without calling it oversteer", () => {
    const spinning: TestFrame = { fraction: 0.3, count: 15, throttle: 255, lateralG: 0, slipAngles: OVERSTEER, rotation: [90, 90, 130, 130] };
    expect(frameDynamics(readTestFrame(testPacket(spinning)), "acc").balance?.state).toBe("oversteer");

    const data = summarise({ laps: [testLap(1, [...cornerLap().slice(0, 4), spinning, { fraction: 0.5, count: 5 }])] });
    expect(phase(data, "exit")).toMatchObject({ oversteerShare: 0, understeerShare: 0, wheelspins: 1, lockups: 0 });
  });

  test("reports a single spin as an event and leaves it out of the pattern", () => {
    const spin = cornerLap({ middle: { slipAngles: OVERSTEER, extraYaw: 4 } });
    const data = summarise({ laps: [testLap(1, cornerLap()), testLap(2, cornerLap()), testLap(3, spin, { valid: false })] });

    expect(data.events).toEqual([{ lap: 3, section: "Rivage (1)", kind: "spin" }]);
    expect(phase(data, "middle")).toMatchObject({ lapsMeasured: 2, lapsWithImbalance: 0, oversteerShare: 0 });
  });

  test("reports a hard kerb strike as an event", () => {
    const strike = cornerLap({
      middle: { packet: (index) => (index < 5 ? { WheelOnRumbleStripFL: 1, SuspensionTravelMFL: index % 2 === 0 ? 0.08 : 0.05 } : {}) },
    });
    const data = summarise({ gameId: "fm-2023", laps: [testLap(7, strike)] });
    expect(data.events).toEqual([{ lap: 7, section: "Rivage (1)", kind: "kerb" }]);
    expect(data.corners).toEqual([]);
  });

  test("returns null rather than zero when slip angles are missing", () => {
    const data = summarise({ laps: [testLap(1, cornerLap())], readFrame: (packet) => readTestFrame(packet, ["tires.tire-slip-angle"]) });
    const middle = phase(data, "middle");
    expect(middle).toMatchObject({ understeerShare: null, oversteerShare: null, severity: null });
    expect(middle.metrics).toMatchObject({ slipAngle: null, gripUse: null, lateralG: { unit: "g", source: "exact" } });
    expect(middle.metrics.lateralG?.mean).toBeCloseTo(1, 6);
  });

  test("omits the entry phase for a corner taken without braking", () => {
    const data = summarise({ laps: [testLap(1, cornerLap({ entry: { brake: 0, throttle: 0 } }))] });
    expect(data.corners.map((entry) => entry.phase)).toEqual(["middle", "exit"]);
  });

  test("follows a corner across the start/finish line", () => {
    const locked = [0.1, 90, 90, 90] as [number, number, number, number];
    const lap = (number: number, lockedAtStart: boolean, lockedAtEnd: boolean) => testLap(number, [
      { fraction: 0.02, count: 5, rotation: lockedAtStart ? locked : undefined },
      { fraction: 0.03, count: 10 },
      { fraction: 0.04, count: 15, throttle: 200, slipAngles: OVERSTEER },
      { fraction: 0.5, count: 10, lateralG: 0, throttle: 255 },
      { fraction: 0.97, count: 25, brake: 200, slipAngles: UNDERSTEER },
      { fraction: 0.99, count: 5, brake: 200, slipAngles: UNDERSTEER, rotation: lockedAtEnd ? locked : undefined },
    ], { startMs: number * 70 * FRAME_MS });
    const data = summarise({ segments: [corner("Last", 9, 0.95, 0.05)], laps: [lap(1, false, true), lap(2, true, false), lap(3, false, false)] });

    expect(phase(data, "entry")).toMatchObject({ lapsMeasured: 3, understeerShare: 1, lockups: 1 });
    expect(phase(data, "middle")).toMatchObject({ lapsMeasured: 2, lockups: 0 });
    expect(phase(data, "exit")).toMatchObject({ lapsMeasured: 2, oversteerShare: 1 });
  });

  test("returns the three corners with the strongest imbalance", () => {
    const segments = [corner("Calm", 1, 0, 0.2), corner("Mild", 2, 0.2, 0.4), corner("Loose", 3, 0.4, 0.6), corner("Push", 4, 0.6, 0.8)];
    const frames: TestFrame[] = [
      { fraction: 0.1, count: 20 },
      { fraction: 0.3, count: 20, slipAngles: [0.1, 0.1, 0.05, 0.05] },
      { fraction: 0.5, count: 20, slipAngles: [0.05, 0.05, 0.15, 0.15] },
      { fraction: 0.7, count: 20, slipAngles: [0.13, 0.13, 0.05, 0.05] },
      { fraction: 0.9, count: 5 },
    ];
    const data = summarise({ segments, laps: [testLap(1, frames)] });
    expect(data.corners.map((entry) => entry.section)).toEqual(["Loose (3)", "Push (4)", "Mild (2)"]);
  });

  test("resolves a turn number and offers options for an unknown corner", () => {
    const segments = [RIVAGE, corner("Pouhon", 10, 0.5, 0.6)];
    const laps = [testLap(1, cornerLap())];
    expect(summarise({ segments, laps, section: "turn 1" }).corners[0]?.section).toBe("Rivage (1)");
    expect(summariseCornerDynamics({ gameId: "acc", segments, laps, section: "Pouhan", readFrame: (packet) => readTestFrame(packet) }))
      .toEqual({ status: "ambiguous", options: ["Pouhon (10)", "Rivage (1)"] });
  });
});
