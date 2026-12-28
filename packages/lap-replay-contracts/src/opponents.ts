import type { SemanticLapTelemetry, SemanticReplayFrame } from "./replay";
import type { LmuResolvedValueWire } from "@raceiq/shared/telemetry/lmu-context";
import type { OpponentLapSummary, OpponentSessionSummary } from "@raceiq/shared/racing/sessions/opponent-laps";
import type { OpponentIndexState } from "@raceiq/shared/racing/sessions/types";

export type { OpponentLapSummary, OpponentSessionSummary };

export type OpponentLapReference =
  | { kind: "player"; lapId: number }
  | { kind: "opponent"; playerLapId: number; opponentLapId: string; sourceRevision: string };

export interface OpponentLapCatalog {
  playerLapId: number;
  sourceRevision: string;
  opponentRetention: "retained" | "removed" | "not-recorded";
  opponentAvailability: "complete" | "incomplete" | "missing" | "corrupt" | null;
  indexState: OpponentIndexState;
  sessions: readonly OpponentSessionSummary[];
  laps: readonly OpponentLapSummary[];
}

export interface OpponentLapComparison {
  playerLapId: number;
  sourceRevision: string;
  opponent: OpponentLapSummary;
  mode: "timing-only" | "telemetry";
  lapDeltaSeconds: LmuResolvedValueWire<number>;
  sectorDeltas: readonly { semanticId: string; deltaSeconds: LmuResolvedValueWire<number> }[];
  traces: readonly {
    semanticId: string;
    unit: string;
    distanceMeters: readonly number[];
    player: readonly LmuResolvedValueWire<number>[];
    opponent: readonly LmuResolvedValueWire<number>[];
  }[];
}

export type OpponentComparisonRequest =
  | { opponentLapId: string; sourceRevision: string; step: 1 }
  | { opponentLapId: string; sourceRevision: string; step: 0.1; start: number; end: number };

export type OpponentDataErrorCode =
  | "INVALID_OPPONENT_COMPARISON" | "LAP_NOT_FOUND" | "OPPONENT_LAP_NOT_FOUND"
  | "SOURCE_CHANGED" | "OPPONENT_DATA_REMOVED" | "OPPONENT_DATA_UNAVAILABLE"
  | "OPPONENT_INDEX_NOT_READY" | "OPPONENT_INDEX_FAILED" | "STORAGE_IO_ERROR";

export type OpponentSemanticLapTelemetry = Omit<SemanticLapTelemetry, "lapId" | "envelopes"> & {
  opponentLapId: string;
  sourceRevision: string;
  envelopes: readonly SemanticReplayFrame[];
};
