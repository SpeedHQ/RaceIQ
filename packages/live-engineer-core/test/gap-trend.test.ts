import { describe, expect, test } from "bun:test";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { GapTrendTracker } from "../src/gap-trend";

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
      ["race.competitor.pit-status", [false, scene.aheadPit === true, false, false]],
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
    expect(result).toEqual({ version: 1, state: "waiting", ahead: null, behind: null });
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
    expect(result?.ahead).toMatchObject({ direction: null, closingSPerLap: null });
    expect(result?.behind?.direction).toBe("closing");
  });

  test("R4: a new stream clears both sides", () => {
    const tracker = warmed("acc");
    const result = feedAt(tracker, "acc", { ...both(12.5), streamId: "stream-b" }, 12.5);
    expect(result?.ahead?.direction).toBeNull();
    expect(result?.behind?.direction).toBeNull();
  });

  test("R5: a negative, over-120 s or missing gap drops that side and its window", () => {
    for (const bad of [-1, 121]) {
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
