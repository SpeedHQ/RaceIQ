import type { GameId } from "../../games/ids";

export type SymptomTreeKind =
  | "entry-understeer" | "entry-oversteer"
  | "mid-understeer" | "mid-oversteer"
  | "fast-understeer" | "fast-oversteer"
  | "power-understeer" | "exit-oversteer" | "exit-wheelspin"
  | "front-lockup" | "bump-instability"
  | "pressure-high" | "tyres-cold"
  | "energy-shortfall";

export type CauseId =
  | "front-mechanical" | "rear-mechanical"
  | "aero-balance-rearward" | "aero-balance-forward"
  | "brake-bias-forward" | "brake-bias-rearward" | "brake-pressure-high"
  | "diff-preload-high" | "diff-preload-low"
  | "ride-height-low" | "damping-soft"
  | "cold-pressure-high" | "tyre-overheating" | "tyre-warm-up" | "tyre-energy-low"
  | "hybrid-rear-regen" | "hybrid-front-regen" | "hybrid-front-deploy"
  | "energy-allocation-low" | "energy-use-high"
  | "driver-entry-speed" | "driver-brake-release" | "driver-throttle" | "driver-kerb";

export type CauseCategory = "mechanical" | "aero" | "tyre" | "brake" | "hybrid" | "driver";

export type EvidenceId =
  | "symptom" | "speed-spread" | "stint-spread" | "lockup-steering"
  | "brake-overlap" | "throttle-onset" | "throttle-rate"
  | "rear-slip-split" | "entry-speed" | "axle-temperature"
  | "pressure-gain" | "bottoming-axle" | "damper-range" | "kerb-contact"
  | "regen-power" | "deploy-torque" | "energy-use";

/** SI or the unit named here. The UI converts temperature, pressure and speed. */
export type EvidenceUnit = "rad" | "ratio" | "fraction" | "celsius" | "psi" | "kph" | "kw" | "nm" | "seconds" | "count";

export type EvidenceFinding =
  | "present"
  | "fast-only" | "slow-only" | "all-speeds"
  | "early-only" | "late-only" | "whole-stint"
  | "trail-braking-only" | "straight-line-only" | "both"
  | "high" | "low" | "cold" | "hot"
  | "one-wheel" | "both-wheels";

export interface EvidenceValue {
  value: number;
  unit: EvidenceUnit;
  /** What the value was compared with; null when it stands alone. */
  reference: number | null;
}

export interface CauseEvidence {
  id: EvidenceId;
  finding: EvidenceFinding;
  effect: "supports" | "contradicts" | "neutral";
  /** At least one. */
  values: [EvidenceValue, ...EvidenceValue[]];
}

export type SkipReason =
  | "channel-unavailable"      // the game does not send it
  | "not-enough-corners"       // too few corners in the other speed band
  | "not-enough-laps"          // stint too short, or no comparison lap
  | "mixed"                    // measured, but no clear pattern
  | "target-unknown";          // measured, but the game has no known target

export interface SkippedEvidence { id: EvidenceId; reason: SkipReason }

export type SideEffectId =
  | "less-rear-stability-braking" | "less-front-braking"
  | "slower-steering-response" | "less-rear-response"
  | "less-high-speed-stability" | "less-top-speed" | "more-high-speed-understeer"
  | "more-exit-oversteer" | "more-entry-understeer"
  | "longer-braking" | "harsher-over-kerbs"
  | "slower-warm-up";

export type SetupDirection = "increase" | "decrease";

export type NoIntentReason =
  | "not-proposed"        // engine has no change for this component on this lap
  | "opposite-direction"  // engine nets the other way over the lap
  | "game-not-supported"; // game has no tune rules (LMU, Forza, others)

export interface CauseChange {
  /** Component name from the rule catalog, or null when no catalog knob fits. */
  component: string | null;
  direction: SetupDirection | null;
  /** Copied from `symptomsToIntents`. Never built here. */
  intent: { magnitude: "small" | "medium" | "large"; scope: "symptom" | "lap" } | null;
  /** Set exactly when `intent` is null. */
  noIntentReason: NoIntentReason | null;
  /** What gets worse. At least one when `component` is not null. */
  sideEffects: SideEffectId[];
}

interface CauseBase { id: CauseId; score: number; evidence: [CauseEvidence, ...CauseEvidence[]] }

export type SymptomCause =
  | (CauseBase & { category: Exclude<CauseCategory, "driver">; change: CauseChange })
  /** Driving causes have no `change`, so they can never reach apply. */
  | (CauseBase & { category: "driver"; change?: never });

export interface UnavailableCause { id: CauseId; missing: EvidenceId }

export interface SymptomCauseTree {
  /** Unique in the response. */
  id: string;
  kind: SymptomTreeKind;
  /** `TuneIssue.symptomId` values this tree explains. */
  symptomIds: [string, ...string[]];
  /** Corner label; null for lap-wide symptoms. */
  corner: string | null;
  distanceFrac: number | null;
  verdict: "ranked" | "inconclusive";
  /** Best first when ranked. Catalog order when inconclusive. */
  causes: SymptomCause[];
  /** Evidence that would separate the leading causes, with why it is missing. */
  undecidedBy: SkippedEvidence[];
  unavailable: UnavailableCause[];
}

export type LapCauseTrees =
  | { available: true; gameId: GameId; lapId: number; stintLapIds: number[];
      trees: SymptomCauseTree[];
      /** Symptoms this game cannot show, so the UI never implies the car is fine. */
      unmeasurable: SymptomTreeKind[] }
  | { available: false; reason: "not-enough-telemetry" };
