import type { GameId } from "../../games/ids";

export type DriverProfileRunStatus = "queued" | "running" | "succeeded" | "failed";

export interface DriverProfileRun {
  id: number;
  scopeKey: string;
  gameId: GameId;
  carId: string | null;
  trackId: string | null;
  poolKey: string;
  status: DriverProfileRunStatus;
  /** JSON snapshot strings; callers own parsing against the relevant schemas. */
  fingerprint: string | null;
  plan: string | null;
  error: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  model: string;
  createdAt: string;
  startedAt: string | null;
  completedAt: string | null;
}
