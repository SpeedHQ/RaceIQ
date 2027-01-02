import { describe, expect, test } from "bun:test";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { GapTrendTracker } from "../../src/gap-trend";

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "test", limitations: [],
});

interface Scene {
  aheadS: number | null;
  behindS: number | null;
  aheadCar?: number;
  behindCar?: number;
  aheadPit?: boolean;
  playerPit?: boolean;
  lastLapS?: number | null;
  streamId?: string;
  override?: Record<string, unknown>;
}

type Variant = "iracing" | "acc" | "ac-evo" | "f1-2025";

const entriesFor = (variant: Variant, scene: Scene): [string, unknown][] => {
  const common: [string, unknown][] = [["race.pit-status", scene.playerPit ? "in_pit" : "out"], ["race.on-pit-road", scene.playerPit === true]];
  if (scene.lastLapS !== null) common.push(["timing.last-lap", scene.lastLapS ?? 90]);
  const aheadCar = scene.aheadCar ?? 6;
  const behindCar = scene.behindCar ?? 7;
  if (variant === "iracing") {
    return [
      ...common,
      ["timing.competitor.relative-gap", [0, scene.aheadS === null ? Number.NaN : -scene.aheadS, scene.behindS ?? Number.NaN, -0.5]],
      ["race.competitor.is-pace-car", [false, false, false, true]],
      ["race.competitor.car-index", [0, 1, 2]],
      ["race.competitor.pit-status", [false, scene.aheadPit === true, false]],
    ];
  }
  if (variant === "f1-2025") {
    return [
      ...common,
      ["race.race-position", 2],
      ["race.competitor.position", [2, 1, 3]],
      ["timing.competitor.gap-to-ahead", [scene.aheadS ?? Number.NaN, 0, scene.behindS ?? Number.NaN]],
      ["race.competitor.pit-status", ["out", scene.aheadPit ? "in_pit" : "out", "out"]],
    ];
  }
  const gaps: [string, unknown][] = [
    ["timing.gap-ahead-ms", scene.aheadS === null ? undefined : scene.aheadS * 1000],
    ["timing.gap-behind-ms", scene.behindS === null ? undefined : scene.behindS * 1000],
  ];
  if (variant === "ac-evo") return [...common, ...gaps];
  return [
    ...common,
    ...gaps,
    ["identity.player-car-index", 5],
    ["race.competitor.car-index", [5, aheadCar, behindCar]],
    ["race.competitor.position", [2, 1, 3]],
    ["race.competitor.pit-status", ["out", scene.aheadPit ? "in_pit" : "out", "out"]],
  ];
};

const frameFor = (variant: Variant, scene: Scene, seconds: number): LiveResolvedSemanticFrame => {
  const entries = entriesFor(variant, scene).map(([id, value]): [string, unknown] => [id, scene.override && id in scene.override ? scene.override[id] : value]);
  return {
    simulator: variant,
    sessionId: 1,
    streamId: scene.streamId ?? "stream-a",
    sequence: Math.round(seconds * 10),
    observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
    ids: entries.map(([id]) => id),
    values: entries.map(([id, value]) => resolved(id, value)),
  };
};

const feedAt = (tracker: GapTrendTracker, variant: Variant, scene: Scene, seconds: number): LiveGapTrendData | null =>
  tracker.feed(frameFor(variant, scene, seconds), seconds * 1000);

const steady = (
  tracker: GapTrendTracker,
  variant: Variant,
  fromS: number,
  toS: number,
  scene: (seconds: number) => Scene,
): LiveGapTrendData | null => {
  let last: LiveGapTrendData | null = null;
  for (let seconds = fromS; seconds <= toS + 1e-9; seconds += 0.5) last = feedAt(tracker, variant, scene(seconds), seconds);
  return last;
};

const closingAhead = (seconds: number): Scene => ({ aheadS: 3 - 0.01 * seconds, behindS: 4 });

const variants: { variant: Variant; aheadId: string | null; behindId: string | null }[] = [
  { variant: "iracing", aheadId: "1", behindId: "2" },
  { variant: "acc", aheadId: "6", behindId: "7" },
  { variant: "ac-evo", aheadId: null, behindId: null },
  { variant: "f1-2025", aheadId: "1", behindId: "2" },
];

describe("GapTrendTracker per source variant", () => {
  for (const { variant, aheadId, behindId } of variants) {
    test(`${variant}: a 0.01 s/s decrease reads closing, scaled by the last lap, with a stable other side`, () => {
      const result = steady(new GapTrendTracker(), variant, 0, 25, closingAhead);
      expect(result?.state).toBe("live");
      expect(result?.ahead).toMatchObject({ carId: aheadId, direction: "closing" });
      expect(result?.ahead?.gapS).toBeCloseTo(3 - 0.01 * 25, 6);
      expect(result?.ahead?.closingSPerLap).toBeCloseTo(0.01 * 90, 6);
      expect(result?.ahead?.closingSPerS).toBeCloseTo(0.01, 6);
      expect(result?.behind).toMatchObject({ carId: behindId, gapS: 4, direction: "stable" });
      expect(result?.behind?.closingSPerLap).toBeCloseTo(0, 9);
    });

    test(`${variant}: a growing gap reads opening with a negative closing value`, () => {
      const result = steady(new GapTrendTracker(), variant, 0, 25, (seconds) => ({ aheadS: 3, behindS: 2 + 0.02 * seconds }));
      expect(result?.behind?.direction).toBe("opening");
      expect(result?.behind?.closingSPerLap).toBeCloseTo(-0.02 * 90, 6);
    });

    test(`${variant}: direction stays null until the window spans 10 s`, () => {
      const tracker = new GapTrendTracker();
      expect(steady(tracker, variant, 0, 9.5, closingAhead)?.ahead?.direction).toBeNull();
      expect(feedAt(tracker, variant, closingAhead(10), 10)?.ahead?.direction).toBe("closing");
    });

    test(`${variant}: without a completed lap the direction is reported and closingSPerLap is null`, () => {
      const result = steady(new GapTrendTracker(), variant, 0, 12, (seconds) => ({ ...closingAhead(seconds), lastLapS: null }));
      expect(result?.ahead).toMatchObject({ direction: "closing", closingSPerLap: null });
      expect(result?.ahead?.closingSPerS).toBeCloseTo(0.01, 6);
    });
  }

  test("a leader has no ahead side and a last-placed car has no behind side", () => {
    for (const variant of ["iracing", "acc", "ac-evo", "f1-2025"] as const) {
      const result = steady(new GapTrendTracker(), variant, 0, 2, () => ({ aheadS: null, behindS: 3 }));
      expect(result?.ahead, variant).toBeNull();
      expect(result?.behind?.gapS, variant).toBe(3);
    }
  });

  test("a source with no valid gap reports waiting", () => {
    const result = feedAt(new GapTrendTracker(), "acc", { aheadS: null, behindS: null }, 0);
    expect(result).toMatchObject({ version: 1, state: "waiting", ahead: null, behind: null, carsAhead: [], trafficAhead: [], carsCloseAhead: 0, incidents: [], riskyCars: [] });
  });

  test("a game without any gap channel yields no gapTrend", () => {
    const frame: LiveResolvedSemanticFrame = {
      simulator: "fm-2023", sessionId: 1, streamId: "fm", sequence: 0,
      observedAt: { domain: "wall-clock", milliseconds: 0 },
      ids: ["race.race-position", "timing.last-lap"],
      values: [resolved("race.race-position", 2), resolved("timing.last-lap", 90)],
    };
    expect(new GapTrendTracker().feed(frame, 0)).toBeNull();
  });

  test("the nearest car on each side wins and a pace car is ignored in iRacing relative gaps", () => {
    const result = feedAt(new GapTrendTracker(), "iracing", {
      aheadS: 3,
      behindS: 4,
      override: {
        "timing.competitor.relative-gap": [0, -8, -3, 6, 4, -0.5, 1],
        "race.competitor.is-pace-car": [false, false, false, false, false, true, true],
        "race.competitor.pit-status": [false, false, false, false, false, false, false],
      },
    }, 0);
    expect(result?.ahead).toMatchObject({ carId: "2", gapS: 3 });
    expect(result?.behind).toMatchObject({ carId: "4", gapS: 4 });
  });
});

test("iRacing pit status follows car index when the pace car at index 0 is left out of the competitor rows", () => {
  const scene = (pit: string[]): Scene => ({
    aheadS: 3,
    behindS: 4,
    override: {
      "timing.competitor.relative-gap": [-20, 0, -2, 3],
      "race.competitor.is-pace-car": [true, false, false, false],
      "race.competitor.car-index": [1, 2, 3],
      "race.competitor.pit-status": pit,
    },
  });
  expect(feedAt(new GapTrendTracker(), "iracing", scene(["out", "in_pit", "out"]), 0)?.carsAhead).toEqual([]);
  expect(feedAt(new GapTrendTracker(), "iracing", scene(["out", "out", "in_pit"]), 0)?.carsAhead).toEqual([{ carId: "2", gapS: 2 }]);
});

const both = (seconds: number): Scene => ({ aheadS: 3 - 0.01 * seconds, behindS: 4 - 0.01 * seconds });

describe("GapTrendTracker resets", () => {
  const warmed = (variant: Variant): GapTrendTracker => {
    const tracker = new GapTrendTracker();
    expect(steady(tracker, variant, 0, 12, both)?.behind?.direction).toBe("closing");
    return tracker;
  };

  test("R1: a changed neighbour id clears only that side", () => {
    const swappedAhead = (variant: Variant, seconds: number): Scene => {
      const scene = both(seconds);
      if (variant === "acc") return { ...scene, aheadCar: 11 };
      if (variant === "iracing") {
        return { ...scene, override: {
          "timing.competitor.relative-gap": [0, Number.NaN, scene.behindS, -0.5, -scene.aheadS!],
          "race.competitor.is-pace-car": [false, false, false, true, false],
          "race.competitor.pit-status": [false, false, false, false, false],
        } };
      }
      return { ...scene, override: {
        "race.competitor.position": [2, 5, 3, 1],
        "timing.competitor.gap-to-ahead": [scene.aheadS, 0, scene.behindS, 0],
        "race.competitor.pit-status": ["out", "out", "out", "out"],
      } };
    };
    const swappedIds = { acc: "11", iracing: "4", "f1-2025": "3" };
    for (const variant of ["acc", "iracing", "f1-2025"] as const) {
      const result = feedAt(warmed(variant), variant, swappedAhead(variant, 12.5), 12.5);
      expect(result?.ahead?.carId, variant).toBe(swappedIds[variant]);
      expect(result?.ahead?.direction, variant).toBeNull();
      expect(result?.behind?.direction, variant).toBe("closing");
    }
  });

  test("R2: a neighbour in the pit lane clears that side; the player in the pits clears both", () => {
    for (const variant of ["acc", "iracing", "f1-2025"] as const) {
      const tracker = warmed(variant);
      const neighbourPit = feedAt(tracker, variant, { ...both(12.5), aheadPit: true }, 12.5);
      expect(neighbourPit?.ahead?.direction, variant).toBeNull();
      expect(neighbourPit?.behind?.direction, variant).toBe("closing");
      const playerPit = feedAt(tracker, variant, { ...both(13), playerPit: true }, 13);
      expect(playerPit?.ahead?.direction, variant).toBeNull();
      expect(playerPit?.behind?.direction, variant).toBeNull();
      const back = feedAt(tracker, variant, both(13.5), 13.5);
      expect(back?.behind?.direction, variant).toBeNull();
    }
  });

  test("R3: a gap jump over 2 s clears that side (the only identity-swap path for AC Evo)", () => {
    const tracker = warmed("ac-evo");
    const result = feedAt(tracker, "ac-evo", { aheadS: 3 - 0.01 * 12.5 + 2.5, behindS: 4 - 0.01 * 12.5 }, 12.5);
    expect(result?.ahead).toMatchObject({ direction: null, closingSPerLap: null, closingSPerS: null });
    expect(result?.behind?.direction).toBe("closing");
  });

  test("R4: a new stream clears both sides", () => {
    const tracker = warmed("acc");
    const result = feedAt(tracker, "acc", { ...both(12.5), streamId: "stream-b" }, 12.5);
    expect(result?.ahead?.direction).toBeNull();
    expect(result?.behind?.direction).toBeNull();
  });

  test("R5: a negative, over-1800 s or missing gap drops that side and its window", () => {
    for (const bad of [-1, 1801]) {
      const tracker = warmed("ac-evo");
      const invalid = feedAt(tracker, "ac-evo", { aheadS: bad, behindS: 4 - 0.125 }, 12.5);
      expect(invalid?.ahead).toBeNull();
      expect(invalid?.behind?.direction).toBe("closing");
      const recovered = feedAt(tracker, "ac-evo", both(13), 13);
      expect(recovered?.ahead?.direction).toBeNull();
    }
    const tracker = warmed("ac-evo");
    expect(feedAt(tracker, "ac-evo", { aheadS: null, behindS: 4 - 0.125 }, 12.5)?.ahead).toBeNull();
    expect(feedAt(tracker, "ac-evo", both(13), 13)?.ahead?.direction).toBeNull();
  });

  test("R5b: a far neighbour beyond 120 s stays available", () => {
    const result = feedAt(new GapTrendTracker(), "ac-evo", { aheadS: 300, behindS: 500 }, 0);
    expect(result?.ahead).toMatchObject({ gapS: 300 });
    expect(result?.behind).toMatchObject({ gapS: 500 });
  });

  test("R6: session time going backwards clears both sides", () => {
    const tracker = warmed("acc");
    const result = feedAt(tracker, "acc", both(5), 5);
    expect(result?.ahead?.direction).toBeNull();
    expect(result?.behind?.direction).toBeNull();
  });

  test("reset() clears windows so a replayed session never inherits a trend", () => {
    const tracker = warmed("acc");
    tracker.reset();
    expect(feedAt(tracker, "acc", both(12.5), 12.5)?.ahead?.direction).toBeNull();
  });
});

describe("GapTrendTracker AC Evo derived gaps", () => {
  const PLAYER_MPS = 50;
  const ROWS = { player: 0, closing: 1, ahead: 2, farAhead: 3, behind: 4, unused: 5, parked: 6, stopper: 7, slow: 8 } as const;

  const alongFor = (row: number, seconds: number): number => {
    switch (row) {
      case ROWS.player: return PLAYER_MPS * seconds;
      case ROWS.closing: return 400 + 45 * seconds;
      case ROWS.ahead: return 500 + PLAYER_MPS * seconds;
      case ROWS.farAhead: return 700 + PLAYER_MPS * seconds;
      case ROWS.behind: return -150 + PLAYER_MPS * seconds;
      case ROWS.stopper: return 800 + PLAYER_MPS * Math.min(seconds, 10);
      case ROWS.slow: return 1000 + 10 * seconds;
      default: return 1250;
    }
  };

  const frameAt = (seconds: number): LiveResolvedSemanticFrame => {
    const xs: number[] = [];
    const zs: number[] = [];
    for (let row = 0; row <= ROWS.slow; row += 1) {
      xs.push(row === ROWS.unused ? 0 : alongFor(row, seconds));
      zs.push(row === ROWS.unused ? 5000 : 0);
    }
    const entries: [string, unknown][] = [
      ["race.pit-status", "out"],
      ["race.on-pit-road", false],
      ["timing.last-lap", 90],
      ["timing.gap-ahead-ms", 0],
      ["timing.gap-behind-ms", 0],
      ["identity.player-car-index", 0],
      ["motion.competitor.position-x", xs],
      ["motion.competitor.position-z", zs],
    ];
    return {
      simulator: "ac-evo",
      sessionId: 1,
      streamId: "evo-stream",
      sequence: Math.round(seconds * 10),
      observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
      ids: entries.map(([id]) => id),
      values: entries.map(([id, value]) => resolved(id, value)),
    };
  };

  const drive = (tracker: GapTrendTracker, fromS: number, toS: number): LiveGapTrendData | null => {
    let last: LiveGapTrendData | null = null;
    for (let seconds = fromS; seconds <= toS + 1e-9; seconds += 0.25) last = tracker.feed(frameAt(seconds), seconds * 1000);
    return last;
  };

  test("reports nothing before any car has driven where the player is", () => {
    const early = drive(new GapTrendTracker(), 0, 1);
    expect(early).toMatchObject({ version: 1, state: "waiting", ahead: null, behind: null, carsAhead: [], trafficAhead: [], carsCloseAhead: 0, incidents: [], riskyCars: [] });
  });

  test("derives ordered gaps ahead and a gap behind within the first lap, ignoring zero native gaps and parked slots", () => {
    const result = drive(new GapTrendTracker(), 0, 20);
    expect(result?.state).toBe("live");
    expect(result?.ahead?.carId).toBe("1");
    expect(result?.carsAhead.map((car) => car.carId)).toEqual(["1", "2", "3"]);
    const gaps = result!.carsAhead.map((car) => car.gapS);
    expect(gaps[0]).toBeCloseTo(6.7, 0);
    expect(gaps[1]).toBeCloseTo(10, 0);
    expect(gaps[2]).toBeCloseTo(14, 0);
    expect(result?.behind?.carId).toBe("4");
    expect(result?.behind?.gapS).toBeCloseTo(3, 0);
  });

  test("flags stopped cars, including one parked on track from the start, and a much slower car nearest first", () => {
    const result = drive(new GapTrendTracker(), 0, 20);
    expect(result?.trafficAhead.map((hazard) => [hazard.carId, hazard.kind])).toEqual([["8", "slow"], ["6", "stopped"], ["7", "stopped"]]);
    expect(result?.trafficAhead[0]?.distanceM).toBeCloseTo(200, -1);
    expect(result?.trafficAhead[0]?.speedMps).toBeCloseTo(10, 0);
    expect(result?.trafficAhead[1]?.distanceM).toBeCloseTo(250, -1);
    expect(result?.trafficAhead[2]?.distanceM).toBeCloseTo(300, -1);
    expect(result?.trafficAhead[2]?.speedMps).toBeLessThan(3);
  });

  test("reads a closing trend on the car that is being caught", () => {
    const result = drive(new GapTrendTracker(), 0, 70);
    expect(result?.ahead?.carId).toBe("1");
    expect(result?.ahead?.gapS).toBeCloseTo(1.1, 0);
    expect(result?.ahead?.direction).toBe("closing");
    expect(result?.ahead?.closingSPerLap).toBeGreaterThan(5);
  });

  test("uses corridor gaps to spot a slowly closing car behind", () => {
    const tracker = new GapTrendTracker();
    tracker.setTrackCorridor({
      leftEdge: [{ x: -1000, z: 6 }, { x: 10000, z: 6 }],
      rightEdge: [{ x: -1000, z: -6 }, { x: 10000, z: -6 }],
    });
    const at = (seconds: number): LiveResolvedSemanticFrame => {
      const base = frameAt(seconds);
      const xIndex = base.ids.indexOf("motion.competitor.position-x");
      const xs = [...(base.values[xIndex]!.value as number[])];
      xs.fill(5000);
      xs[ROWS.player] = PLAYER_MPS * seconds;
      xs[ROWS.behind] = 50.5 * seconds - 100;
      const values = base.values.map((value, index) => index === xIndex ? resolved("motion.competitor.position-x", xs) : value);
      return { ...base, values };
    };
    let last: LiveGapTrendData | null = null;
    for (let seconds = 0; seconds <= 30; seconds += 0.25) last = tracker.feed(at(seconds), seconds * 1000);
    expect(last?.behind?.direction).toBe("closing");
    expect(last?.behind?.gapS).toBeCloseTo((100 - 0.5 * 30) / 50.5, 1);
  });

  test("a new stream drops the learned timing grid", () => {
    const tracker = new GapTrendTracker();
    drive(tracker, 0, 20);
    const other = { ...frameAt(20.25), streamId: "evo-stream-2" };
    expect(tracker.feed(other, 20_250)).toMatchObject({ version: 1, state: "waiting", ahead: null, behind: null, carsAhead: [], trafficAhead: [], carsCloseAhead: 0, incidents: [], riskyCars: [] });
  });

  test("a car in a known corner is not reported as a slow car ahead", () => {
    const edge = (z: number) => Array.from({ length: 151 }, (_, index) => ({ x: -200 + index * 10, z }));
    const corridor = { leftEdge: edge(6), rightEdge: edge(-6) };
    const withLapFraction = (seconds: number): LiveResolvedSemanticFrame => {
      const base = frameAt(seconds);
      return {
        ...base,
        ids: [...base.ids, "timing.lap-fraction"],
        values: [...base.values, resolved("timing.lap-fraction", (50 * seconds + 200) / 1500)],
      };
    };
    const run = (segments: NamedSegment[] | null): LiveGapTrendData | null => {
      const tracker = new GapTrendTracker();
      tracker.setTrackCorridor(corridor);
      if (segments) tracker.setTrackSegments(segments);
      let last: LiveGapTrendData | null = null;
      for (let seconds = 0; seconds <= 20 + 1e-9; seconds += 0.25) last = tracker.feed(withLapFraction(seconds), seconds * 1000);
      return last;
    };
    expect(run(null)?.trafficAhead.some((hazard) => hazard.kind === "slow")).toBe(true);
    expect(run([{ type: "corner", name: "T1", startFrac: 0.8, endFrac: 0.98 }])?.trafficAhead.some((hazard) => hazard.kind === "slow")).toBe(false);
  });
});

describe("GapTrendTracker AC Evo incidents", () => {
  const MPS = 50;
  const stopAt: Record<number, [number, number]> = { 3: [100, 400], 4: [-100, 420], 5: [-110, 440] };

  const xFor = (row: number, seconds: number): number => {
    if (row === 0 || row === 1 || row === 2) return MPS * seconds;
    if (row === 6) return 420;
    if (row === 7) return 0;
    const [start, stop] = stopAt[row]!;
    return Math.min(start + MPS * seconds, stop);
  };

  const frameAt = (seconds: number, runOffM = 0, timeLeftMs?: number): LiveResolvedSemanticFrame => {
    const xs = Array.from({ length: 8 }, (_, row) => xFor(row, seconds));
    const zs = Array.from({ length: 8 }, (_, row) =>
      row === 7 ? 5000 : row * 1.5 + (row === 3 ? runOffM * Math.min(Math.max((xs[3]! - 300) / 100, 0), 1) : 0));
    const entries: [string, unknown][] = [
      ["race.pit-status", "out"],
      ["race.on-pit-road", false],
      ["identity.player-car-index", 0],
      ["motion.competitor.position-x", xs],
      ["motion.competitor.position-z", zs],
      ["timing.lap-fraction", (MPS * seconds) / 10_000],
      ...(timeLeftMs === undefined ? [] : [["timing.lap-number", 3], ["timing.total-laps", 0], ["timing.session-time-left-ms", timeLeftMs]] satisfies [string, unknown][]),
    ];
    return {
      simulator: "ac-evo",
      sessionId: 1,
      streamId: "incident-stream",
      sequence: Math.round(seconds * 10),
      observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
      ids: entries.map(([id]) => id),
      values: entries.map(([id, value]) => resolved(id, value)),
    };
  };

  const run = (tracker: GapTrendTracker, fromS: number, toS: number, runOffM = 0): LiveGapTrendData | null => {
    let last: LiveGapTrendData | null = null;
    for (let seconds = fromS; seconds <= toS + 1e-9; seconds += 0.25) last = tracker.feed(frameAt(seconds, runOffM), seconds * 1000);
    return last;
  };

  const corner = (name: string, number: number): NamedSegment =>
    ({ type: "corner", name, number, startFrac: 0.03, endFrac: 0.05 });

  test("a car dropping from racing speed to a stop on the driven surface is one crash, parked slots ignored", () => {
    const tracker = new GapTrendTracker();
    tracker.setTrackSegments([corner("Eau Rouge", 2)]);
    const result = run(tracker, 0, 10);
    expect(result?.incidents).toHaveLength(1);
    expect(result?.incidents[0]).toMatchObject({ kind: "crash", carCount: 1, cornerLabel: "Eau Rouge" });
  });

  test("cars that stop after race time is up are no incident", () => {
    const stopsIn = (timeLeftMs: (seconds: number) => number): number => {
      const tracker = new GapTrendTracker();
      let incidents = 0;
      for (let seconds = 0; seconds <= 16; seconds += 0.25) incidents = Math.max(incidents, tracker.feed(frameAt(seconds, 0, timeLeftMs(seconds)), seconds * 1000)!.incidents.length);
      return incidents;
    };
    expect(stopsIn((seconds) => 300_000 - seconds * 1000)).toBe(1);
    expect(stopsIn((seconds) => (seconds < 2 ? 2_000 : 350_000) - seconds * 1000)).toBe(0);
  });

  test("a car stopped deep in the run-off is still placed at its corner", () => {
    const tracker = new GapTrendTracker();
    tracker.setTrackSegments([corner("Eau Rouge", 2)]);
    expect(run(tracker, 0, 10, 50)?.incidents[0]).toMatchObject({ kind: "crash", cornerLabel: "Eau Rouge" });
  });

  test("further stops nearby upgrade the same incident to a pileup and it expires after 60 s", () => {
    const tracker = new GapTrendTracker();
    tracker.setTrackSegments([corner("", 10)]);
    const crash = run(tracker, 0, 10)?.incidents[0];
    const pileup = run(tracker, 10.25, 16)?.incidents[0];
    expect(pileup).toMatchObject({ kind: "pileup", carCount: 3, cornerLabel: "turn 10" });
    expect(pileup?.id).toBe(crash?.id);
    expect(run(tracker, 16.25, 75)?.incidents).toEqual([]);
  });

  test("the label is null without segments and unnamed corners still give their turn number", () => {
    const unlabelled = new GapTrendTracker();
    expect(run(unlabelled, 0, 10)?.incidents[0]?.cornerLabel).toBeNull();
    const generated = new GapTrendTracker();
    generated.setTrackSegments([{ type: "corner", name: "T4", startFrac: 0.03, endFrac: 0.05 }]);
    expect(run(generated, 0, 10)?.incidents[0]?.cornerLabel).toBe("turn 4");
    const nameless = new GapTrendTracker();
    nameless.setTrackSegments([{ type: "corner", name: "", startFrac: 0.03, endFrac: 0.05 }]);
    expect(run(nameless, 0, 10)?.incidents[0]?.cornerLabel).toBe("turn 1");
    const numbered = new GapTrendTracker();
    numbered.setTrackSegments([{ type: "corner", name: "Turn 4", number: 4, startFrac: 0.03, endFrac: 0.05 }]);
    expect(run(numbered, 0, 10)?.incidents[0]?.cornerLabel).toBe("turn 4");
  });

  test("a crash on a straight is placed after the corner it leads out of", () => {
    const straight = new GapTrendTracker();
    straight.setTrackSegments([
      { type: "corner", name: "La Source", number: 1, startFrac: 0.9, endFrac: 0.95 },
      { type: "corner", name: "Eau Rouge", number: 2, startFrac: 0.01, endFrac: 0.02 },
    ]);
    expect(run(straight, 0, 10)?.incidents[0]).toMatchObject({ cornerLabel: "Eau Rouge", afterCorner: true });
    const unnamedPrevious = new GapTrendTracker();
    unnamedPrevious.setTrackSegments([
      { type: "corner", name: "La Source", number: 1, startFrac: 0.9, endFrac: 0.95 },
      { type: "corner", name: "", startFrac: 0.01, endFrac: 0.02 },
    ]);
    expect(run(unnamedPrevious, 0, 10)?.incidents[0]).toMatchObject({ cornerLabel: "turn 1", afterCorner: true });
  });
});

describe("GapTrendTracker AC Evo pit and teleport handling", () => {
  const MPS = 50;
  type Mode = "pit" | "teleport" | "track";
  const frameAt = (mode: Mode, seconds: number): LiveResolvedSemanticFrame => {
    const racer = (offset: number): number => offset + MPS * seconds;
    let target = 0;
    if (mode === "track") target = Math.min(200 + MPS * seconds, 400);
    else if (mode === "pit") target = seconds < 6 ? 200 + MPS * seconds : 2000 + Math.min(22 * (seconds - 6), 30) + (seconds > 8 ? 0 : 0);
    else target = seconds < 6 ? 200 + MPS * seconds : 2000;
    const pitZ = mode === "track" ? 0 : seconds < 6 ? 0 : 400;
    const entries: [string, unknown][] = [
      ["race.pit-status", "out"],
      ["identity.player-car-index", 0],
      ["motion.competitor.position-x", [racer(0), racer(30), target]],
      ["motion.competitor.position-z", [0, 2, pitZ]],
      ["timing.lap-fraction", 0.04],
    ];
    return {
      simulator: "ac-evo", sessionId: 1, streamId: "pit-" + mode, sequence: Math.round(seconds * 10),
      observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
      ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
    };
  };
  const run = (mode: Mode, toS: number): LiveGapTrendData | null => {
    const tracker = new GapTrendTracker();
    let last: LiveGapTrendData | null = null;
    for (let seconds = 0; seconds <= toS + 1e-9; seconds += 0.25) last = tracker.feed(frameAt(mode, seconds), seconds * 1000);
    return last;
  };

  test("a real on-track stop is still a crash", () => {
    expect(run("track", 12)?.incidents[0]).toMatchObject({ kind: "crash", carCount: 1 });
  });

  test("slowing into the pit lane and stopping at the box is neither an incident nor a stopped hazard", () => {
    const result = run("pit", 16);
    expect(result?.incidents).toEqual([]);
    expect(result?.trafficAhead).toEqual([]);
  });

  test("a position jump to the pits never counts as a stop", () => {
    const result = run("teleport", 12);
    expect(result?.incidents).toEqual([]);
    expect(result?.trafficAhead).toEqual([]);
  });
});

describe("GapTrendTracker close traffic ahead", () => {
  const MPS = 50;
  const frameAt = (seconds: number, simulator: "ac-evo" | "acc", pitLaneCar: boolean): LiveResolvedSemanticFrame => {
    const racer = (offset: number): number => offset + MPS * seconds;
    const xs = [racer(0), racer(20), racer(40), racer(60)];
    const zs = [0, 0, 0, 0];
    if (pitLaneCar) {
      xs.push(100 + 8 * seconds);
      zs.push(30);
    }
    const entries: [string, unknown][] = [
      ["race.pit-status", "out"],
      ["identity.player-car-index", 0],
      ["motion.competitor.position-x", xs],
      ["motion.competitor.position-z", zs],
      ["race.competitor.pit-status", xs.map(() => "out")],
      ["timing.gap-ahead-ms", 1000],
      ["timing.gap-behind-ms", 1000],
      ["timing.lap-fraction", 0.04],
    ];
    return {
      simulator, sessionId: 1, streamId: `close-${simulator}-${pitLaneCar}`, sequence: Math.round(seconds * 10),
      observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
      ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
    };
  };
  const run = (simulator: "ac-evo" | "acc", pitLaneCar: boolean): LiveGapTrendData | null => {
    const tracker = new GapTrendTracker();
    let last: LiveGapTrendData | null = null;
    for (let seconds = 0; seconds <= 10; seconds += 0.25) last = tracker.feed(frameAt(seconds, simulator, pitLaneCar), seconds * 1000);
    return last;
  };

  test("counts on-track cars within about two seconds ahead and ignores a slow pit-lane car beside the straight", () => {
    expect(run("ac-evo", false)?.carsCloseAhead).toBe(3);
    expect(run("ac-evo", true)?.carsCloseAhead).toBe(3);
  });

  test("reads track-map positions for sources that do not derive their gaps from them", () => {
    expect(run("acc", true)?.carsCloseAhead).toBe(3);
  });
});

describe("GapTrendTracker AC Evo risky cars", () => {
  const MPS = 50;
  const crasherX = (seconds: number): number =>
    seconds <= 6 ? 100 + MPS * seconds : Math.min(400 + MPS * Math.max(0, seconds - 20), 700);

  const frameAt = (seconds: number): LiveResolvedSemanticFrame => {
    const drive = MPS * seconds;
    const xs = [drive, drive, crasherX(seconds), 0];
    const zs = [0, 1.5, 3, 5000];
    const entries: [string, unknown][] = [
      ["race.pit-status", "out"],
      ["race.on-pit-road", false],
      ["identity.player-car-index", 0],
      ["motion.competitor.position-x", xs],
      ["motion.competitor.position-z", zs],
      ["race.competitor.driver-name", ["Player", "Bea", "Ann", ""]],
      ["race.competitor.car-number", [1, 2, 7, 4]],
      ["timing.lap-fraction", drive / 10_000],
    ];
    return {
      simulator: "ac-evo", sessionId: 1, streamId: "risky-stream", sequence: Math.round(seconds * 10),
      observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
      ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
    };
  };

  const run = (tracker: GapTrendTracker, fromS: number, toS: number): LiveGapTrendData | null => {
    let last: LiveGapTrendData | null = null;
    for (let seconds = fromS; seconds <= toS + 1e-9; seconds += 0.25) last = tracker.feed(frameAt(seconds), seconds * 1000);
    return last;
  };

  test("a car is listed from its first incident, graded by its count, and a new session clears the list", () => {
    const tracker = new GapTrendTracker();
    const first = run(tracker, 0, 10);
    expect(first?.incidents).toHaveLength(1);
    expect(first?.riskTracked).toBe(true);
    expect(first?.riskyCars).toEqual([{ carId: "2", level: "low", incidentCount: 1, trackCutCount: 0, driverName: "Ann", carNumber: "7" }]);
    const second = run(tracker, 10.25, 30);
    expect(second?.riskyCars).toEqual([{ carId: "2", level: "medium", incidentCount: 2, trackCutCount: 0, driverName: "Ann", carNumber: "7" }]);
    expect(tracker.feed(frameAt(1), 1000)?.riskyCars).toEqual([]);
  });
});
