import { describe, expect, test } from "bun:test";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { AcEvoLapTimer } from "../../src/ac-evo-lap-timer";
import { GapTrendTracker } from "../../src/gap-trend";

const RADIUS_M = 300;
const STEP_S = 0.1;
const PLAYER_LAP_S = 60;

const onCircle = (lapFraction: number): [number, number] => [RADIUS_M * Math.cos(2 * Math.PI * lapFraction), RADIUS_M * Math.sin(2 * Math.PI * lapFraction)];
const fractionAt = (timeS: number, lapS: number, startFraction: number): number => (((timeS / lapS + startFraction) % 1) + 1) % 1;

interface CarPlan {
  lapS: number;
  startFraction: number;
  /** Return a position override for the frame, or null to keep the track position. */
  override?: (timeS: number) => [number, number] | null;
  skipWhen?: (timeS: number) => boolean;
  presentFrom?: number;
}

function drive(timer: AcEvoLapTimer, plans: readonly CarPlan[], fromS: number, toS: number, keys?: readonly string[], jitter?: (frame: number) => number): void {
  const stepS = jitter ? 0.01 : STEP_S;
  for (let timeS = fromS, frame = 0; timeS <= toS + 1e-9; timeS += stepS, frame += 1) {
    const present = plans.filter((plan) => (plan.presentFrom ?? 0) <= timeS);
    const xs: number[] = [];
    const zs: number[] = [];
    present.forEach((plan) => {
      const [x, z] = plan.override?.(timeS) ?? onCircle(fractionAt(timeS, plan.lapS, plan.startFraction));
      xs.push(x);
      zs.push(z);
    });
    timer.update({
      keys: keys ?? present.map((_, row) => String(row)),
      stableKeys: keys !== undefined,
      playerRow: 0,
      xs,
      zs,
      timeMs: Math.round(timeS * 1000) + (jitter?.(frame) ?? 0),
      playerLapFraction: fractionAt(timeS, PLAYER_LAP_S, plans[0]!.startFraction),
      skip: (row) => present[row]?.skipWhen?.(timeS) === true,
    });
  }
}

const player: CarPlan = { lapS: PLAYER_LAP_S, startFraction: 0.5 };

describe("AcEvoLapTimer", () => {
  test("times opponent laps crossing-to-crossing within 0.05 s of the driven lap", () => {
    const timer = new AcEvoLapTimer();
    drive(timer, [player, { lapS: 63.7, startFraction: 0.31 }, { lapS: 58.35, startFraction: 0.9 }], 0, 260);
    expect(timer.lapOf("1")!.lastLapS!).toBeCloseTo(63.7, 1);
    expect(Math.abs(timer.lapOf("1")!.lastLapS! - 63.7)).toBeLessThan(0.05);
    expect(Math.abs(timer.lapOf("2")!.bestLapS! - 58.35)).toBeLessThan(0.05);
  });

  test("E2: the first partial lap is never published; the first full lap needs two crossings", () => {
    const timer = new AcEvoLapTimer();
    const car: CarPlan = { lapS: 63.7, startFraction: 0.31 };
    drive(timer, [player, car], 0, 70);
    expect(timer.lapOf("1")).toBeNull();
    drive(timer, [player, car], 70.1, 140);
    expect(Math.abs(timer.lapOf("1")!.lastLapS! - 63.7)).toBeLessThan(0.05);
  });

  test("E3: a teleport inside a lap discards that lap", () => {
    const timer = new AcEvoLapTimer();
    const car: CarPlan = { lapS: 63.7, startFraction: 0.31, override: (timeS) => (timeS > 95 && timeS < 95.15 ? [-RADIUS_M, 40] : null) };
    drive(timer, [player, car], 0, 135);
    expect(timer.lapOf("1")).toBeNull();
    drive(timer, [player, car], 135.1, 200);
    expect(Math.abs(timer.lapOf("1")!.lastLapS! - 63.7)).toBeLessThan(0.05);
  });

  test("E3: a teleport over the line after standing still is not a lap", () => {
    const timer = new AcEvoLapTimer();
    const override = (timeS: number) => (timeS > 100 && timeS < 103 ? onCircle(0.9735) : timeS >= 103 ? onCircle(0.016) : null);
    drive(timer, [player, { lapS: 63.7, startFraction: 0.31, override }], 0, 104);
    expect(timer.lapOf("1")).toBeNull();
  });

  test("E3: a pit visit inside a lap discards that lap", () => {
    const timer = new AcEvoLapTimer();
    const car: CarPlan = { lapS: 63.7, startFraction: 0.31, skipWhen: (timeS) => timeS > 80 && timeS < 90 };
    drive(timer, [player, car], 0, 135);
    expect(timer.lapOf("1")).toBeNull();
    drive(timer, [player, car], 135.1, 200);
    expect(timer.lapOf("1")).not.toBeNull();
  });

  test("E3: a gap in samples longer than the continuity window discards the lap", () => {
    const timer = new AcEvoLapTimer();
    const car: CarPlan = { lapS: 63.7, startFraction: 0.31 };
    drive(timer, [player, car], 0, 70);
    drive(timer, [player, car], 75, 140);
    expect(timer.lapOf("1")).toBeNull();
  });

  test("a fast car keeps its lap through a short gap in samples", () => {
    const timer = new AcEvoLapTimer();
    const fast: CarPlan = { lapS: 25, startFraction: 0.31 };
    drive(timer, [player, fast], 0, 50);
    drive(timer, [player, fast], 50.7, 70);
    expect(Math.abs(timer.lapOf("1")!.lastLapS! - 25)).toBeLessThan(0.05);
  });

  test("E4: a car joining changes the slot set and resets every slot history", () => {
    const timer = new AcEvoLapTimer();
    const car: CarPlan = { lapS: 63.7, startFraction: 0.31 };
    const late: CarPlan = { lapS: 70, startFraction: 0.1, presentFrom: 150 };
    drive(timer, [player, car, late], 0, 149.9);
    expect(timer.lapOf("1")).not.toBeNull();
    drive(timer, [player, car, late], 150, 150.2);
    expect(timer.lapOf("1")).toBeNull();
  });

  test("E4: a car that joins leaves the others alone when every car has its own id", () => {
    const timer = new AcEvoLapTimer();
    const car: CarPlan = { lapS: 63.7, startFraction: 0.31 };
    drive(timer, [player, car], 0, 100, ["player", "rival"]);
    drive(timer, [{ lapS: 70, startFraction: 0.1 }, car], 100.1, 140, ["late", "rival"]);
    expect(Math.abs(timer.lapOf("rival")!.lastLapS! - 63.7)).toBeLessThan(0.05);
  });

  test("positions that repeat and then catch up in one short step keep the lap", () => {
    const timer = new AcEvoLapTimer();
    const held = (lapS: number, startFraction: number): CarPlan => ({ lapS, startFraction, override: (timeS) => onCircle(fractionAt(Math.floor(timeS / 0.06) * 0.06, lapS, startFraction)) });
    drive(timer, [player, held(20, 0.31)], 0, 100, undefined, (frame) => frame % 2 === 0 ? 4 : 0);
    expect(Math.abs(timer.lapOf("1")!.lastLapS! - 20)).toBeLessThan(0.1);
  });

  test("E5: session time going backwards resets the learned gate and laps", () => {
    const timer = new AcEvoLapTimer();
    const car: CarPlan = { lapS: 63.7, startFraction: 0.31 };
    drive(timer, [player, car], 0, 140);
    expect(timer.lapOf("1")).not.toBeNull();
    drive(timer, [player, car], 0, 0.2);
    expect(timer.lapOf("1")).toBeNull();
  });

  test("a car driving the wrong way over the line never starts a lap", () => {
    const timer = new AcEvoLapTimer();
    const reverse: CarPlan = { lapS: -63.7, startFraction: 0.31 };
    drive(timer, [player, reverse], 0, 200);
    expect(timer.lapOf("1")).toBeNull();
  });
});

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "test", limitations: [],
});

function acEvoFrame(timeS: number, plans: readonly CarPlan[], streamId = "evo-a", playerBestS: number | null = null): LiveResolvedSemanticFrame {
  const points = plans.map((plan) => onCircle(fractionAt(timeS, plan.lapS, plan.startFraction)));
  const entries: [string, unknown][] = [
    ["identity.player-car-index", 0],
    ["motion.competitor.position-x", points.map(([x]) => x)],
    ["motion.competitor.position-z", points.map(([, z]) => z)],
    ["timing.lap-fraction", fractionAt(timeS, PLAYER_LAP_S, plans[0]!.startFraction)],
    ["timing.last-lap", PLAYER_LAP_S],
    ["race.pit-status", "out"],
  ];
  if (playerBestS !== null) entries.push(["timing.best-lap", playerBestS]);
  return {
    simulator: "ac-evo", sessionId: 1, streamId, sequence: Math.round(timeS * 10),
    observedAt: { domain: "wall-clock", milliseconds: timeS * 1000 },
    ids: entries.map(([id]) => id),
    values: entries.map(([id, value]) => resolved(id, value)),
  };
}

describe("AC Evo derived pace through the gap-trend tracker", () => {
  const cars = [player, { lapS: 63.7, startFraction: 0.45 }, { lapS: 58.35, startFraction: 0.62 }];

  test("IA2: fastestLap is the quickest observed opponent, labelled derived, and the player keeps native timing", () => {
    const tracker = new GapTrendTracker();
    let last = null;
    for (let timeS = 0; timeS <= 260; timeS += STEP_S) last = tracker.feed(acEvoFrame(timeS, cars, "evo-a", 61), timeS * 1000);
    expect(last?.fastestLap).toMatchObject({ carId: "2", isPlayer: false, scope: "overall", source: "derived", name: null });
    expect(Math.abs(last!.fastestLap!.lapS - 58.35)).toBeLessThan(0.05);
    expect(last?.playerPace).toMatchObject({ lastLapS: PLAYER_LAP_S, bestLapS: 61, source: "native" });
  });

  test("E5: a new stream drops every derived lap", () => {
    const tracker = new GapTrendTracker();
    for (let timeS = 0; timeS <= 200; timeS += STEP_S) tracker.feed(acEvoFrame(timeS, cars), timeS * 1000);
    const afterReset = tracker.feed(acEvoFrame(200.1, cars, "evo-b"), 200_100);
    expect(afterReset?.fastestLap).toBeNull();
  });
});
