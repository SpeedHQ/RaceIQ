import { describe, expect, test } from "bun:test";
import { loadPracticeMarkerCandidates } from "@raceiq/backend-core/live-strategy/input-marker-tracker";
import { parseIRacingSessionType } from "@raceiq/capture-formats/iracing/session-info";
import { selectPracticeReferences } from "@raceiq/shared/racing/practice/reference";
import { isReferencePracticeSession } from "@raceiq/shared/racing/sessions/session-type";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";

function lap(id: number, time: number, extra: Partial<LapMeta> = {}): LapMeta {
  return { id, sessionId: 1, lapNumber: id, lapTime: time, isValid: true, classification: "pace", gameId: "f1-2025", trackId: "mexico", carId: "mercedes", createdAt: "2026-01-01", ownership: "mine", telemetryAvailable: true, processing: { state: "ready", stage: null, error: null }, ...extra };
}

describe("practice reference selection", () => {
  test("selects personal best, closest real step and fastest local candidate", () => {
    const result = selectPracticeReferences([lap(1, 90), lap(2, 89.70, { ownership: "others" }), lap(3, 89.62, { ownership: "others" }), lap(4, 85, { ownership: "others" })], "f1-2025", "mexico", "mercedes");
    expect(result.personalBest?.id).toBe(1);
    expect(result.targetSeconds).toBe(89.64);
    expect(result.nextStep?.id).toBe(3);
    expect(result.fastest?.id).toBe(4);
  });

  test("never fabricates a close reference and respects tolerance", () => {
    const laps = [lap(1, 90), lap(2, 89, { ownership: "others" })];
    expect(selectPracticeReferences(laps, "f1-2025", "mexico", "mercedes").nextStep).toBeNull();
    expect(selectPracticeReferences(laps, "f1-2025", "mexico", "mercedes", 1).nextStep?.id).toBe(2);
  });

  test("excludes invalid, incomplete, unmatched, unavailable and foreign personal bests", () => {
    const laps = [lap(1, 90), lap(2, 80, { isValid: false }), lap(3, 81, { classification: null }), lap(4, 82, { trackId: "other" }), lap(5, 83, { carId: "other" }), lap(6, 84, { telemetryAvailable: false }), lap(7, 85, { processing: { state: "processing", stage: "capture", error: null } }), lap(8, 89.64, { ownership: "others" })];
    const result = selectPracticeReferences(laps, "f1-2025", "mexico", "mercedes");
    expect(result.candidates.map((candidate) => candidate.id)).toEqual([8, 1]);
    expect(result.personalBest?.id).toBe(1);
    expect(selectPracticeReferences([laps[7]!], "f1-2025", "mexico", "mercedes").nextStep).toBeNull();
  });

  test("chooses newest equal-time lap and recomputes when personal best changes", () => {
    const result = selectPracticeReferences([lap(1, 90), lap(2, 90), lap(3, 89.9)], "f1-2025", "mexico", "mercedes");
    expect(result.personalBest?.id).toBe(3);
    expect(result.targetSeconds).toBeCloseTo(89.5404);
    expect(result.candidates.map((candidate) => candidate.id)).toEqual([3, 2, 1]);
  });

  test("accepts published standalone captures but rejects explicitly empty ones", () => {
    const result = selectPracticeReferences([lap(1, 90, { telemetryAvailable: false, standaloneCaptureReady: true, rawFrameCount: 300 }), lap(2, 89, { rawFrameCount: 0 })], "f1-2025", "mexico", "mercedes");
    expect(result.candidates.map((candidate) => candidate.id)).toEqual([1]);
  });
});

test.each(["Practice 1", "test-day", "short-practice", "time-trial", "time_attack", "hotlap", "hot-stint"])(
  "%s allows reference practice", (type) => expect(isReferencePracticeSession(type)).toBe(true),
);
test.each(["race", "qualifying", "hotlap-superpole", null])(
  "%s does not allow reference practice", (type) => expect(isReferencePracticeSession(type)).toBe(false),
);

test("iRacing Offline Testing and AMS2 test enable practice references", () => {
  const type = parseIRacingSessionType("SessionInfo:\n  Sessions:\n  - SessionNum: 0\n    SessionType: Offline Testing\n", 0);
  expect(type).toBe("offline_testing");
  expect(isReferencePracticeSession(type)).toBe(true);
  expect(isReferencePracticeSession("test")).toBe(true);
});

test("the worker receives ranked fallback recordings for fastest and next step", async () => {
  const catalog = selectPracticeReferences([
    lap(1, 90),
    lap(2, 89.64, { ownership: "others" }),
    lap(3, 89.70, { ownership: "others" }),
    lap(4, 80, { ownership: "others" }),
    lap(5, 81, { ownership: "others" }),
  ], "f1-2025", "mexico", "mercedes");
  const calls: number[][] = [];
  const result = await loadPracticeMarkerCandidates(catalog, 4000, undefined, async ({ candidates, trackLengthM }) => {
    expect(trackLengthM).toBe(4000);
    calls.push(candidates.map((candidate) => candidate.id));
    // The fastest and closest recordings are unreadable. The worker
    // selects the first usable candidate instead of returning waiting.
    const readable = candidates.find((candidate) => ![2, 4].includes(candidate.id));
    return readable ? { lapTimeS: readable.lapTimeS, brakes: [], throttles: [] } : null;
  });
  expect(calls).toEqual([[2, 3], [4, 5, 2, 3, 1]]);
  expect(result["next-step"]?.lapTimeS).toBe(89.70);
  expect(result["fastest-local"]?.lapTimeS).toBe(81);
});
