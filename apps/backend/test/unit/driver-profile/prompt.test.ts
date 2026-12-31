import { describe, expect, test } from "bun:test";

import { buildDriverProfilerPrompt } from "../../../src/driver-profile/prompt";
import type { DriverProfileOverview, DriverTrait } from "@raceiq/shared/racing/driver-profile/overview";
import {
  parseDriverProfileSummary,
  parseStoredDriverProfileSummary,
  DriverProfileSummarySchema,
} from "@raceiq/shared/integrations/ai/driver-profile-summary";

const trait = (id: DriverTrait["id"], score: number | null): DriverTrait => ({
  id,
  sampleUnit: "laps",
  current: { score, samples: score === null ? 0 : 12 },
  previous: { score: null, samples: 0 },
  delta: null,
  unavailableReason: score === null ? "not-enough-evidence" : null,
  topDetector: null,
  minimum: { score: 10, week: 10 },
  samplesNeeded: null,
  weeks: [],
  findings: [],
});

const overview: DriverProfileOverview = {
  version: 1,
  gameId: "fm-2023",
  career: { laps: 0, drivenSeconds: 0, distanceMeters: null, distanceLaps: 0, circuits: 0, sessions: 0, pendingSessions: 0 },
  windows: {
    current: { from: "2026-04-01T00:00:00.000Z", to: "2026-06-30T00:00:00.000Z" },
    previous: { from: "2026-01-01T00:00:00.000Z", to: "2026-04-01T00:00:00.000Z" },
  },
  coverage: { eligibleLaps: 12, analysedLaps: 12, currentAnalysedLaps: 12 },
  traits: [trait("braking", 83), trait("trail-braking", 40), trait("throttle", null)],
  strength: null,
  next: null,
  faults: [{ id: "driving-coasting", trait: "braking", lapsAffected: 6, lapsChecked: 12, medianTimeLossS: null }],
  pace: {
    current: { paceLaps: 0, medianPacePct: null, cleanRate: null },
    previous: { paceLaps: 0, medianPacePct: null, cleanRate: null },
    paceDeltaPct: null,
    cleanRateDelta: null,
    paceDirection: "unavailable",
    weeks: [],
  },
};

const valid = {
  headline: "Coasting is the thing to fix",
  summary: "Over the last 90 days coasting recurred in half of the checked laps.",
  advice: [{ faultId: "driving-coasting", action: "Release the brake into throttle sooner." }],
};

describe("DriverProfileSummarySchema", () => {
  test("bounds advice and rejects missing or extra fields", () => {
    expect(DriverProfileSummarySchema.safeParse(valid).success).toBe(true);
    const item = valid.advice[0]!;
    for (const invalid of [
      { headline: valid.headline, summary: valid.summary },
      { ...valid, advice: [item, item, item, item] },
      { ...valid, advice: [{ ...item, action: "x".repeat(241) }] },
      { ...valid, sessionPlan: [] },
      { ...valid, headline: "x".repeat(81) },
    ]) {
      expect(DriverProfileSummarySchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("parses leading prose and markdown fences", () => {
    expect(parseDriverProfileSummary(`Here you go:\n\`\`\`json\n${JSON.stringify(valid)}\n\`\`\``).success).toBe(true);
    expect(parseDriverProfileSummary('{"headline":"cut off').success).toBe(false);
  });

  test("stored runs without advice read as ungrounded; broken advice is rejected", () => {
    const { advice: _, ...legacy } = valid;
    expect(parseStoredDriverProfileSummary(JSON.stringify(legacy))).toEqual({ success: true, data: { ...legacy, advice: [] }, grounded: false });
    expect(parseStoredDriverProfileSummary(JSON.stringify(valid))).toEqual({ success: true, data: valid, grounded: true });
    expect(parseStoredDriverProfileSummary(JSON.stringify({ ...valid, advice: null })).success).toBe(false);
    expect(parseStoredDriverProfileSummary("not json").success).toBe(false);
  });
});

describe("buildDriverProfilerPrompt", () => {
  test("supplies measured traits and fault ids, omitting what was not measured", () => {
    const prompt = buildDriverProfilerPrompt({ overview });
    expect(prompt).toContain("LAST 90 DAYS");
    expect(prompt).toContain("braking: 83/100");
    expect(prompt).toContain("driving-coasting: 6 of 12 checked laps");
    expect(prompt).toContain("descriptive only");
    expect(prompt).not.toContain("throttle:");
    expect(prompt).not.toContain("0 pace laps");
    expect(prompt).not.toContain("measured loss");
  });

  test("does not call unanalysed laps fault-free", () => {
    const unanalysed = { ...overview, faults: [], coverage: { ...overview.coverage, currentAnalysedLaps: 0 } };
    expect(buildDriverProfilerPrompt({ overview: unanalysed })).toContain("faults are unknown");
    expect(buildDriverProfilerPrompt({ overview: unanalysed })).not.toContain("No faults were found.");
    expect(buildDriverProfilerPrompt({ overview: { ...overview, faults: [] } })).toContain("No faults were found.");
  });

  test("preserves non-English language directive", () => {
    expect(buildDriverProfilerPrompt({ overview, language: "de" })).toContain('Write all prose in language code "de".');
  });
});
