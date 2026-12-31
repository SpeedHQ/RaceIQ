import type { LmuLiveContextWire } from "@raceiq/shared/telemetry/lmu-context";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { LapDetectorCoverage, LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";

export interface SemanticReplayFrame {
  sequence: number;
  observedAt: { domain: string; milliseconds: number };
  receivedAt: { domain: string; milliseconds: number };
  simulator: string;
  values: Array<{ semanticId: string; value: unknown; unit?: string | null; state?: string; freshness?: string }>;
  lmu?: LmuLiveContextWire;
}
/**
 * Where each corner's bumpstop engages (FL, FR, RL, RR), in metres of the game's
 * suspension travel. AC EVO only. `source` names the setup it came from: the setup
 * linked to the lap, the lap's experiment setup, or the installed car's default.
 */
export interface SuspensionStops {
  bumpstopM: [number, number, number, number];
  source: "lap-setup" | "experiment-setup" | "car-default";
}
export interface SemanticLapTelemetry {
  lapId: number;
  requestedSemanticIds: readonly string[];
  sectorTimes?: number[] | null;
  sectorStarts?: number[] | null;
  insights?: LapInsight[];
  detectorCoverage?: LapDetectorCoverage[];
  parseError?: string | null;
  suspensionStops?: SuspensionStops | null;
  /** Parked height the suspension colors are placed around; null when the car never stood still in the recording. */
  suspensionIdle?: SuspensionIdle | null;
  envelopes: SemanticReplayFrame[];
}
