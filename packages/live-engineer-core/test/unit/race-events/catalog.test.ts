import { describe, expect, test } from "bun:test";
import { RACE_ENGINEER_AUTOMATIC_EVENTS, RACE_ENGINEER_EVENT_SOURCES } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import { RaceEventDetector, RACE_EVENT_DETECTORS } from "@raceiq/live-engineer-core/race-events/detector";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";

const value = (semanticId: string, current: unknown): ResolvedValue<unknown> => ({ semanticId, value: current, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh", confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 }, provenance: {} as ResolvedValue<unknown>["provenance"], schemaVersion: "test", limitations: [] });
const frame = (sequence: number, streamId = "stream", values: readonly [string, unknown][] = [
  ["session.session-state", 5], ["timing.lap-number", sequence + 1], ["timing.lap-fraction", sequence / 10],
  ["race.flag-status", "green"], ["race.pit-status", false], ["fuel.fuel-percent", 50],
  ["damage.engine-damage", 0], ["identity.car-left-right", 0],
  ["race.competitor.car-index", [7]],
]): LiveResolvedSemanticFrame => ({ simulator: "acc", sessionId: 1, streamId, sequence, observedAt: { domain: "wall-clock", milliseconds: sequence * 1000 }, ids: values.map(([id]) => id), values: values.map(([id, current]) => value(id, current)) });

describe("Race Engineer ACC trigger catalog", () => {
  test("keeps exact 25-family catalog with RaceIQ sources", () => {
    expect(RACE_EVENT_DETECTORS.map((item) => item.family)).toEqual([...RACE_ENGINEER_AUTOMATIC_EVENTS, "Spotter"]);
    expect(RACE_EVENT_DETECTORS).toHaveLength(25);
    expect(RACE_EVENT_DETECTORS.every((item) => item.source.path.startsWith("packages/live-engineer-core/") && item.source.symbols.length > 0)).toBe(true);
    expect(RACE_ENGINEER_EVENT_SOURCES.Spotter?.[0]?.symbols).toEqual(["Spotter"]);
  });

  test("derives capabilities from each descriptor required semantic IDs", () => {
    const capabilities = new RaceEventDetector().capabilities("acc");
    expect(capabilities.ConditionsMonitor.state).toBe("active");
    expect(capabilities.Strategy.state).toBe("active");
    expect(capabilities.Battery.state).toBe("unavailable");
    expect(capabilities.Position.reasonCode).toBeDefined();
  });

  test("uses canonical semantic requirements instead of game branches", () => {
    const capabilities = new RaceEventDetector().capabilities("fm-2023");
    expect(capabilities.Position.state).toBe("active");
    expect(Object.values(capabilities).every((capability) => capability.reasonCode !== "no-game-branch")).toBe(true);
  });

  test("does not emit when fresh arrays are value-equal", () => {
    const catalog = new RaceEventDetector();
    catalog.detect(frame(0));
    const events = catalog.detect(frame(1, "stream", [
      ["session.session-state", 5], ["timing.lap-number", 1], ["timing.lap-fraction", 0],
      ["race.flag-status", "green"], ["race.pit-status", false], ["fuel.fuel-percent", 50],
      ["damage.engine-damage", 0], ["identity.car-left-right", 0],
      ["race.competitor.car-index", [7]],
    ])).events;
    expect(events).toHaveLength(0);
  });

  test("owns timeline epoch and increments exactly once per stream change", () => {
    const catalog = new RaceEventDetector();
    expect(catalog.detect(frame(0)).timelineEpoch).toBe(1);
    expect(catalog.detect(frame(1)).timelineEpoch).toBe(1);
    expect(catalog.detect(frame(0, "next")).timelineEpoch).toBe(2);
    expect(catalog.detect(frame(1, "next")).timelineEpoch).toBe(2);
    expect(catalog.detect(frame(2, "next")).timelineEpoch).toBe(2);
  });
});
