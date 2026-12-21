import { describe, expect, test } from "bun:test";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { GapTrendTracker } from "../src/gap-trend";
import { RaceEventFrame } from "../src/race-events/frame";
import { familyTrigger } from "../src/race-events/dispatch";
import { createPreviousValueState } from "../src/race-events/common";
import { raceEventSource, type RaceEventDraftV1, type RaceEventV1 } from "../src/race-events/contracts";
import { renderRaceEngineerEvent } from "../src/live-engineer-renderer";
import type { LiveGapTrendData, LiveTrafficHazard } from "@raceiq/shared/telemetry/live/gap-trend";

const triggerTimings = familyTrigger("Timings");

const resolved = (semanticId: string, value: unknown): ResolvedValue<unknown> => ({
  semanticId, value, unit: null, mappingStatus: "direct", state: "ok", confidence: 1, freshness: "fresh",
  confidenceComponents: { semanticFidelity: 1, freshness: 1, inputCompleteness: 1 },
  provenance: {} as never, schemaVersion: "test", limitations: [],
});

const acEvoFrame = (seconds: number, aheadS: number, behindS: number): LiveResolvedSemanticFrame => {
  const entries: [string, unknown][] = [
    ["session.session-type", "race"],
    ["session.session-state", 5],
    ["race.pit-status", "out"],
    ["race.on-pit-road", false],
    ["race.flag-status", "green"],
    ["race.safety-car-status", 0],
    ["session.session-flags", 0x4],
    ["motion.speed", 50],
    ["timing.lap-fraction", 0],
    ["timing.last-lap", 90],
    ["timing.gap-ahead-ms", aheadS * 1000],
    ["timing.gap-behind-ms", behindS * 1000],
  ];
  return {
    simulator: "ac-evo",
    sessionId: 1,
    streamId: "ac-evo-gap-callout-integration",
    sequence: Math.round(seconds * 10),
    observedAt: { domain: "wall-clock", milliseconds: seconds * 1000 },
    ids: entries.map(([id]) => id),
    values: entries.map(([id, value]) => resolved(id, value)),
  };
};

const eventOf = (draft: RaceEventDraftV1): RaceEventV1 => ({
  ...draft,
  eventId: `test/${draft.eventKey}`,
  family: "Timings",
  sessionId: "test",
  timelineEpoch: 1,
  sourceSequence: 1,
  sessionTimeMs: 20_000,
  source: raceEventSource("Timings"),
});

const hazardTrend = (trafficAhead: readonly LiveTrafficHazard[]): LiveGapTrendData => ({
  version: 1,
  state: "live",
  ahead: null,
  behind: null,
  carsAhead: [],
  trafficAhead,
  carsCloseAhead: 0,
  incidents: [],
  riskTracked: false,
  riskyCars: [],
  playerPace: null,
  fastestLap: null,
});

const trafficHazard = (kind: "stopped" | "slow", distanceM: number): LiveTrafficHazard => ({
  carId: "12",
  distanceM,
  speedMps: kind === "stopped" ? 0 : 10,
  kind,
  side: null,
  blocking: null,
  coverage: null,
  clearSide: null,
});

const renderDraftTexts = (draft: RaceEventDraftV1, seed: string) =>
  new Set(Array.from({ length: 20 }, (_, index) =>
    renderRaceEngineerEvent(eventOf(draft), { seed: `${seed}-${index}` })?.text));

const hazardText = (eventKey: string, trafficAhead: readonly LiveTrafficHazard[]) => {
  const state = createPreviousValueState();
  const frame = new RaceEventFrame(acEvoFrame(20, 5, 5));
  const result = triggerTimings({
    frame,
    context: { simulator: "ac-evo", sessionActive: true, formation: false, caution: false, pit: false, spectating: false, gapTrend: hazardTrend(trafficAhead) },
    sessionTimeMs: 20_000,
  }, state);
  const drafts = result === null ? [] : "eventKey" in result ? [result] : [...result];
  const draft = drafts.find((item) => item.eventKey === eventKey);
  expect(draft).toBeDefined();
  return [...renderDraftTexts(draft!, "hazard")];
};

const callGapAndHazardOnTrack = (kind: "stopped" | "slow") => {
  const state = createPreviousValueState();
  const frame = new RaceEventFrame(acEvoFrame(20, 5, 5));
  const trend: LiveGapTrendData = {
    ...hazardTrend([trafficHazard(kind, 100)]),
    ahead: { carId: "12", gapS: 2, direction: "closing", closingSPerLap: 0.5, closingSPerS: 0.15, pace: null },
  };
  const result = triggerTimings({
    frame,
    context: { simulator: "ac-evo", sessionActive: true, formation: false, caution: false, pit: false, spectating: false, gapTrend: trend },
    sessionTimeMs: 20_000,
  }, state);
  const drafts = result === null ? [] : "eventKey" in result ? [result] : [...result];
  return {
    keys: drafts.map((draft) => draft.eventKey),
    gapTexts: [...renderDraftTexts(drafts.find((draft) => draft.eventKey === "gap-ahead-closing")!, "gap")],
    hazardTexts: [...renderDraftTexts(drafts.find((draft) => draft.eventKey === `hazard-${kind}-ahead`)!, "hazard")],
  };
};

describe("AC Evo gap callouts from realistic stationary-pack gaps", () => {
  test("a 0.05 s/s closing ahead and growing behind reach the tracker, detector, and spoken callout", () => {
    const tracker = new GapTrendTracker();
    let trend: ReturnType<GapTrendTracker["feed"]> = null;
    for (let tenth = 0; tenth <= 200; tenth += 1) {
      const seconds = tenth / 10;
      trend = tracker.feed(acEvoFrame(seconds, 2.4 - 0.05 * seconds, 1 + 0.05 * seconds), seconds * 1000);
    }
    expect(trend?.ahead?.direction).toBe("closing");
    expect(trend?.ahead?.closingSPerS).toBeCloseTo(0.05, 6);
    expect(trend?.behind?.direction).toBe("opening");
    expect(trend?.behind?.closingSPerS).toBeCloseTo(-0.05, 6);

    const state = createPreviousValueState();
    const frame = new RaceEventFrame(acEvoFrame(20, 1.4, 2));
    const result = triggerTimings({
      frame,
      context: { simulator: "ac-evo", sessionActive: true, formation: false, caution: false, pit: false, spectating: false, gapTrend: trend },
      sessionTimeMs: 20_000,
    }, state);
    const drafts = result === null ? [] : "eventKey" in result ? [result] : [...result];
    expect(drafts.map(draft => draft.eventKey)).toEqual(["gap-ahead-closing", "gap-behind-growing"]);

    const aheadTexts = new Set(Array.from({ length: 20 }, (_, index) =>
      renderRaceEngineerEvent(eventOf(drafts[0]!), { seed: `pack-${index}` })?.text));
    expect([...aheadTexts]).toContain("You're closing on the car ahead, one point four seconds gap.");
    const behindTexts = new Set(Array.from({ length: 20 }, (_, index) =>
      renderRaceEngineerEvent(eventOf(drafts[1]!), { seed: `pack-${index}` })?.text));
    expect([...behindTexts]).toContain("You're pulling away, two seconds to the car behind.");
  });
});

describe("AC Evo hazard callouts", () => {
  test("a stopped car ahead reaches the detector and spoken callout", () => {
    const texts = hazardText("hazard-stopped-ahead", [trafficHazard("stopped", 100)]);
    expect(texts.some((text) => text?.startsWith("Car stopped"))).toBe(true);
  });

  test("a slow car ahead reaches the detector and spoken callout", () => {
    const texts = hazardText("hazard-slow-ahead", [trafficHazard("slow", 100)]);
    expect(texts.some((text) => text?.startsWith("Slow car ahead"))).toBe(true);
  });

  test.each(["stopped", "slow"] as const)("still calls the gap when a %s car is ahead on track", (kind) => {
    const result = callGapAndHazardOnTrack(kind);
    expect(result.keys).toEqual(expect.arrayContaining(["gap-ahead-closing", `hazard-${kind}-ahead`]));
    expect(result.gapTexts.some((text) => text?.includes("closing on the car ahead"))).toBe(true);
    expect(result.hazardTexts.some((text) => text?.startsWith(kind === "stopped" ? "Car stopped" : "Slow car ahead"))).toBe(true);
  });
});
