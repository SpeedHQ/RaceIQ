import type { LmuResolvedValueWire } from "../../telemetry/lmu-context";

type OpponentLapReason =
  | "partial-lap" | "invalid-lap" | "unknown-validity" | "restricted-channels"
  | "missing-timing" | "missing-distance" | "missing-position" | "no-comparable-data";

export interface OpponentLapSummary {
  opponentLapId: string;
  sessionKey: string;
  vehicleId: number;
  incarnation: number;
  driverName: string | null;
  carName: string | null;
  className: string | null;
  lapNumber: number | null;
  coverage: "complete" | "partial";
  validity: "valid" | "invalid" | "unknown";
  lapTime: LmuResolvedValueWire<number>;
  sectors: readonly { semanticId: string; duration: LmuResolvedValueWire<number> }[];
  comparableSemanticIds: readonly string[];
  mode: "timing-only" | "telemetry" | "unavailable";
  reasons: readonly OpponentLapReason[];
}

export interface OpponentSessionSummary {
  opponentSessionId: string;
  sessionKey: string;
  vehicleId: number;
  incarnation: number;
  driverName: string | null;
  carName: string | null;
  className: string | null;
  lapIds: readonly string[];
}
