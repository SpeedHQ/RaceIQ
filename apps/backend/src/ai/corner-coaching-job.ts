import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { CornerCue } from "@raceiq/assistant/ai/compare-corner-cues";
import { defineWorkerJob } from "@raceiq/worker-pool/job";

export type CornerCueKind = CornerCue["kind"];

export type CornerReference = {
  name: string; start: number; targetRank: "unranked" | "slower" | "joint-fastest" | "fastest"; practiceComparison: boolean;
  status: "quicker" | "timing-unavailable" | "no-comparable-lap" | "no-quicker-corner"; targetSeconds: number | null; targetExitKmh: number | null;
  reference: { lapId: number; lapNumber: number; seconds: number; exitKmh: number | null; cue: CornerCue | null } | null;
  quickerBySeconds: number | null; timedLaps: number; quickerLaps: number; samePatternLaps: number | null;
};

export interface CornerCoachingInput {
  readonly targetId: number;
  /** Pace-eligible laps in scope. No references are searched when the target is not one of them. */
  readonly roster: readonly LapMeta[];
}

export type CornerCoachingAnalysis =
  | { readonly available: false; readonly reason: string }
  | {
    readonly available: true;
    readonly targetLap: number;
    /** Start fractions of corners where the target coasts after releasing the brake. */
    readonly coasts: ReadonlySet<number>;
    readonly references: Readonly<Record<CornerCueKind, readonly CornerReference[]>>;
    /** False when a lap was missing or its telemetry could not be read. */
    readonly allDecoded: boolean;
  };

export const cornerCoaching = defineWorkerJob<CornerCoachingInput, CornerCoachingAnalysis>("corner-coaching", "ai-coaching");
