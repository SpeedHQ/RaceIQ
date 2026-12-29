import { evidenceCompoundKey } from "../contracts/optimize-race-plan";
import type { RacePlanBaseline } from "@raceiq/shared/racing/strategy/race-plan";
import type { RankedPlan } from "@raceiq/shared/racing/strategy/race-time-strategy";

export function enrichPlanSources(plan: RankedPlan, baseline: RacePlanBaseline | null): RankedPlan {
  if (!baseline) return plan;
  return {
    ...plan,
    stints: plan.stints.map((stint) => {
      if (stint.sourceStints) return { ...stint, sourceSessionId: null, sourceStintId: null };
      const matches = baseline.sources.filter((source) =>
        source.compounds.every((compound, index) => evidenceCompoundKey(compound ?? null) === evidenceCompoundKey(stint.compounds[index] ?? null)));
      if (matches.length > 0) {
        return {
          ...stint,
          compounds: matches[0]!.compounds,
          sourceSessionId: null,
          sourceStintId: null,
          sourceStints: matches.map((match) => ({ sessionId: match.sessionId, stintId: match.id })),
        };
      }
      return { ...stint, sourceSessionId: null, sourceStintId: null };
    }),
  };
}
