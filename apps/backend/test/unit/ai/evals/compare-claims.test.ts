import { expect, test } from "bun:test";
import { compareDirectionalityScorer } from "@raceiq/assistant/mastra/evals/scorers/compare-directionality";
import type { InputsCompareResult } from "@raceiq/assistant/ai/inputs-compare-prompt";
import { auditCompareClaims } from "../../../../scripts/quality/compare-claim-audit";

for (const [verdict, expected, score] of [
  ["Lap A is 2.292s slower by the listed lap times.", "B", 1],
  ["Lap B was faster overall.", "B", 1],
  ["Lap B was 2.292 seconds slower.", "A", 1],
  ["Lap B was faster.", "A", 0],
  ["Lap B was faster. Lap A is quicker.", "B", 0],
  ["Lap A is faster overall, Lap B is quicker through T3.", "A", 1],
  ["Lap B is quicker through T3, but Lap A is faster overall.", "A", 1],
  ["Lap A gains time.", "A", 1],
  ["Lap A gains time.", "B", 0],
  ["Lap A is faster at 1:37.9.", "A", 1],
  ["Lap A is faster at 1:37.9.", "B", 0],
  ["Lap B is faster in Turn 3.", "B", 0],
  ["Lap B is faster in Turn 3, but Lap A is faster at 1:37.9.", "A", 1],
  ["Lap B is quicker in sector 3 (1:05.2 vs 1:05.9).", "B", 0],
  ["Lap B is faster at 0:45 into the lap.", "B", 0],
  ["Lap B is faster in Turn 3 (exit at 1:02.3). Lap A is faster overall.", "A", 1],
  ["Lap B is quicker in sector 3 (1:05.2 vs 1:05.9). Lap A is faster overall.", "A", 1],
  ["Lap B is faster through T3 at 0:42.1. Lap A is faster at 1:37.9.", "A", 1],
  ["Cannot determine a winner.", "B", 0],
] as const) {
  test(`${expected}: ${verdict}`, async () => {
    const output = JSON.stringify({ verdict, coaching: [{ detail: "Lap A is faster at corner entry." }] });
    expect((await compareDirectionalityScorer.run({ input: "", output, groundTruth: { fasterLap: expected } })).score).toBe(score);
  });
}

const prompt = `[Paddock Hill Bend (1)] (corner, 0-457m) Δ=+0.000s A=0.000s B=0.000s
  A: thr avg 61.5%/max 100.0%/full 47.6%
  B: thr avg 56.9%/max 100.0%/full 42.1%
[Druids (2)] (corner, 457-716m) Δ=+0.000s A=0.000s B=0.000s
  A: thr avg 50.6%/max 100.0%/full 38.4%
  A events: brake_on @474m, full_throttle @458m, lift_off_throttle @471m
  B: thr avg 51.0%/max 100.0%/full 30.6%
  B events: brake_on @474m, full_throttle @458m, lift_off_throttle @471m`;
function report(name: string, throttle: string, deltaSeconds = 0): InputsCompareResult {
  return { verdict: "", coaching: [], segments: [{ name, deltaSeconds, throttle, action: "", brake: "", steering: "", severity: "minor" }], actions: [] };
}

test("rejects the reversed Paddock Hill comparison despite correctly quoted percentages", () => {
  const checks = auditCompareClaims(prompt, report("Paddock Hill Bend (1)", "Lap A reaches full-throttle duration less often (47.6% versus 42.1%)."));
  expect(checks).toContainEqual(expect.objectContaining({ check: "full throttle comparison", status: "incorrect" }));
});
test("a segment-start event cannot establish throttle recovery after a lift", () => {
  const checks = auditCompareClaims(prompt, report("Druids (2)", "Both laps lift at 471m and return to full throttle at 458m."));
  expect(checks).toContainEqual(expect.objectContaining({ check: "post-lift recovery", status: "incorrect" }));
});
test("rejects invented measured gains but does not treat an unmatched throttle claim as correct", () => {
  const checks = auditCompareClaims(prompt, report("Druids (2)", "Lap B gained 0.45 seconds.", 0.45));
  expect(checks.filter(c => c.status === "incorrect").map(c => c.check)).toEqual(["segment delta", "time attribution"]);
  expect(checks).toContainEqual(expect.objectContaining({ check: "full throttle comparison", status: "ungraded" }));
});
