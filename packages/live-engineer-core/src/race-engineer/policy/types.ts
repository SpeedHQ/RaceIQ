import type { SpotterEventV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import type { RaceEngineerEventFamily } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { RaceEventBatchV1, RaceEventV1 } from "../../race-events/contracts";

export type CalloutPriority = "high" | "normal" | "low";
type PriorityRule = CalloutPriority | ((event: RaceEventV1) => CalloutPriority);

export interface PolicyShared {
  spotterQuietUntilMs: number;
  readonly riskWarnedAtMs: Map<string, number>;
  slowCarCalledAtMs: number;
  stoppedCarsCalled: { readonly atMs: number; readonly many: boolean };
}

/** A white flag this soon after a slow-car call adds nothing. The reverse still speaks, because only the slow-car call says where the car is. */
export const SLOW_CAR_WARNING_WINDOW_MS = 5_000;

interface FilterInput {
  readonly rule: CalloutRule;
  readonly events: readonly RaceEventV1[];
  readonly batch: RaceEventBatchV1;
  readonly nowMs: number;
  readonly shared: PolicyShared;
  readonly carsCloseAhead: (radiusM: number) => number;
  /** Cars driven past on track since the last call; calling it uses them up. */
  readonly takeCarsPassed: () => number;
}

export type FilterEmission =
  | { readonly event: RaceEventV1; readonly priority?: CalloutPriority }
  | { readonly spotter: SpotterEventV1 };

export interface CalloutFilter<S> {
  readonly family: RaceEngineerEventFamily;
  readonly placement: "family" | "last";
  createState(): S;
  step(input: FilterInput, state: S): readonly FilterEmission[];
}

export interface SpotterTiming {
  readonly overlapDelayMs: number;
  readonly alongsideHoldMs: number;
  readonly clearDelayMs: number;
  readonly stillThereMs: number;
  readonly staleStateMs: number;
}

export interface CalloutRule {
  readonly speak: boolean;
  readonly priority: PriorityRule;
  readonly cooldown: "default" | "none";
  readonly expiresMs: number;
  readonly settleMs?: number;
  readonly staleMs?: number;
  readonly quietMs?: number;
  readonly packRadiusM?: number;
  readonly urgentFlags?: readonly string[];
  readonly wheelDetachedRank?: number;
  readonly spotter?: SpotterTiming;
  readonly filter?: CalloutFilter<any>;
}

export interface PolicySubmission {
  readonly event: RaceEventV1;
  readonly rule: CalloutRule;
  readonly priority: CalloutPriority;
}

export interface PolicySpotterCallout {
  readonly event: SpotterEventV1;
  readonly priority: CalloutPriority;
  readonly expiresMs: number;
}

export interface PolicyDecision {
  readonly submissions: readonly PolicySubmission[];
  readonly spotter: readonly PolicySpotterCallout[];
  readonly noRule: readonly RaceEventV1[];
}
