import { describe, expect, test } from "bun:test";
import { causeIntentLookup } from "@raceiq/assistant/ai/cause-intents";
import { changeWarnings, formatCauseReport } from "@raceiq/assistant/ai/cause-report";
import { symptomsToIntents } from "@raceiq/assistant/ai/tune-recommend";
import type { Phase, PhaseSymptom, SpeedBand, TuneSymptoms } from "@raceiq/backend-core/ai/tune-symptoms";
import type { SymptomCauseTree } from "@raceiq/shared/racing/tuning/causes";

function lapWith(phases: Partial<Record<Phase, Partial<PhaseSymptom>>>[], speedBand: SpeedBand = "slow"): TuneSymptoms {
  return {
    corners: phases.map((given, position) => ({
      index: position + 1, label: `T${position + 1}`, speedBand,
      phases: (["entry", "mid", "exit"] as const).map((phase) => ({
        phase, balance: "neutral", balanceMagnitude: 0, brakeLockup: false, bottoming: false, ...given[phase],
      })),
    })),
    aggregate: {
      balance: "neutral", understeerCorners: [], oversteerCorners: [], lockupCorners: [], bottomingCorners: [],
      tyrePressure: null, tyreTemp: null, damper: null, weightTransfer: null, energy: null,
    },
  };
}

const understeer = { balance: "understeer", balanceMagnitude: 0.06 } as const;
const oversteer = { balance: "oversteer", balanceMagnitude: -0.06 } as const;
const midUndersteer = ["c1:mid:understeer"];

describe("causeIntentLookup", () => {
  test("repeats what the tune engine proposes for the lap", () => {
    const symptoms = lapWith([{ mid: understeer }, { entry: { brakeLockup: true, lockupWheels: ["FL"] } }]);
    const lookup = causeIntentLookup(symptoms, "acc", "");
    const intents = symptomsToIntents(symptoms, "acc", { maxIntents: Infinity });
    expect(intents.length).toBeGreaterThan(0);
    for (const { component, direction, magnitude } of intents) {
      expect(lookup([], component, direction)).toEqual({ intent: { magnitude, scope: "lap" }, noIntentReason: null });
    }
  });

  test("prefers the proposal for the symptom over a larger one for the lap", () => {
    const symptoms = lapWith([{ mid: understeer }, { mid: understeer }, { mid: understeer }]);
    const [own] = symptomsToIntents(lapWith([{ mid: understeer }]), "acc", { maxIntents: Infinity });
    expect(symptomsToIntents(symptoms, "acc", { maxIntents: Infinity })[0]!.magnitude).not.toBe(own!.magnitude);
    expect(causeIntentLookup(symptoms, "acc", "")(midUndersteer, "Front Anti-Roll Bar", "decrease"))
      .toEqual({ intent: { magnitude: own!.magnitude, scope: "symptom" }, noIntentReason: null });
  });

  test("offers no change that the rest of the lap turns around", () => {
    const symptoms = lapWith([{ mid: understeer }, { mid: oversteer }, { mid: oversteer }, { mid: oversteer }], "fast");
    expect(symptomsToIntents(symptoms, "acc", { maxIntents: Infinity })).toMatchObject([{ component: "Rear Wing", direction: "increase" }]);
    expect(causeIntentLookup(symptoms, "acc", "")(midUndersteer, "Rear Wing", "decrease"))
      .toEqual({ intent: null, noIntentReason: "opposite-direction" });
  });

  test("says when the engine proposes the other direction, or nothing", () => {
    const lookup = causeIntentLookup(lapWith([{ mid: understeer }]), "acc", "");
    expect(lookup(midUndersteer, "Front Anti-Roll Bar", "increase")).toEqual({ intent: null, noIntentReason: "opposite-direction" });
    expect(lookup(midUndersteer, "Unknown Knob", "increase")).toEqual({ intent: null, noIntentReason: "not-proposed" });
  });

  test("a game without setup rules gets no proposal", () => {
    expect(causeIntentLookup(lapWith([{ mid: understeer }]), "lmu", "")(midUndersteer, "Front Anti-Roll Bar", "decrease"))
      .toEqual({ intent: null, noIntentReason: "game-not-supported" });
  });
});

describe("cause report for the setup engineer", () => {
  const tree = (corner: string): SymptomCauseTree => ({
    id: `${corner}:mid`, symptomIds: [`${corner}:mid`], kind: "mid-understeer", corner, distanceFrac: null, verdict: "inconclusive",
    causes: [
      { id: "aero-balance-rearward", category: "aero", score: 0, evidence: [{ id: "symptom", finding: "present", effect: "neutral", values: [{ value: 0.06123, unit: "rad", reference: 0.02 }] }],
        change: { component: "Rear Wing", direction: "decrease", intent: null, noIntentReason: "opposite-direction", sideEffects: ["less-high-speed-stability"] } },
      { id: "driver-entry-speed", category: "driver", score: 0, evidence: [{ id: "symptom", finding: "present", effect: "neutral", values: [{ value: 0.06, unit: "rad", reference: null }] }] },
    ],
    undecidedBy: [{ id: "speed-spread", reason: "not-enough-corners" }], unavailable: [],
  });
  const lap = (trees: SymptomCauseTree[]) => formatCauseReport({ available: true, gameId: "acc", lapId: 1, stintLapIds: [], trees, unmeasurable: [] });

  test("keeps the verdict, the missing evidence and what a change makes worse", () => {
    const report = lap([tree("T1")])!;
    for (const text of ["T1: mid understeer [inconclusive", "0.061 rad vs 0.02", "Rear Wing decrease", "less stable at high speed", "driving cause, not a setup change", "too few corners to compare"]) {
      expect(report).toContain(text);
    }
  });

  test("has nothing to say without trees and says how many it left out", () => {
    expect(lap([])).toBeNull();
    expect(formatCauseReport({ available: false, reason: "not-enough-telemetry" })).toBeNull();
    expect(lap(Array.from({ length: 14 }, (_, index) => tree(`T${index + 1}`)))).toContain("2 more symptoms");
  });

  test("warns only about changes the catalog knows", () => {
    expect(changeWarnings("Rear Wing", "decrease")).toEqual(["The car is less stable at high speed."]);
    expect(changeWarnings("Unknown Knob", "decrease")).toEqual([]);
  });
});
