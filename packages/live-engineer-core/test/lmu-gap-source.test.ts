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

const frame = (seconds: number, ahead: number, behind: number, onPitRoad: boolean): LiveResolvedSemanticFrame => {
  const entries: [string, unknown][] = [
    ["race.on-pit-road", onPitRoad], ["timing.last-lap", 100], ["timing.gap.car-ahead", ahead], ["timing.gap.car-behind", behind],
  ];
  return {
    simulator: "lmu", sessionId: 1, streamId: "s", sequence: Math.round(seconds * 10),
    observedAt: { domain: "session", milliseconds: seconds * 1000 },
    ids: entries.map(([id]) => id), values: entries.map(([id, value]) => resolved(id, value)),
  };
};

const run = (gapAt: (t: number) => [number, number], onPitRoad = false): LiveGapTrendData | null => {
  const tracker = new GapTrendTracker();
  let result: LiveGapTrendData | null = null;
  for (let t = 0; t <= 20; t += 0.5) {
    const [ahead, behind] = gapAt(t);
    result = tracker.feed(frame(t, ahead, behind, onPitRoad), t * 1000);
  }
  return result;
};

describe("LMU native gap trend", () => {
  test("closing ahead and growing behind read from native seconds gaps", () => {
    const result = run((t) => [3 - 0.02 * t, 2 + 0.02 * t]);
    expect(result?.state).toBe("live");
    expect(result?.ahead?.direction).toBe("closing");
    expect(result?.ahead?.closingSPerS).toBeCloseTo(0.02, 4);
    expect(result?.ahead?.closingSPerLap).toBeCloseTo(2, 3);
    expect(result?.behind?.direction).toBe("opening");
    expect(result?.carsAhead.length).toBe(1);
    expect(result?.carsAhead[0]?.gapS).toBeCloseTo(2.6, 3);
  });

  test("steady gap reads stable and a non-positive gap reads no neighbour", () => {
    expect(run(() => [2, 2])?.ahead?.direction).toBe("stable");
    const none = run(() => [0, -1]);
    expect(none?.ahead).toBeNull();
    expect(none?.behind).toBeNull();
  });

  test("player in the pit lane blocks the trend", () => {
    expect(run((t) => [3 - 0.02 * t, 2], true)?.ahead?.direction).toBeNull();
  });
});
