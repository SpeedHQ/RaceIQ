import type { GameId } from "@raceiq/shared/games/ids";
import {
  processTelemetryBatch as processBatch,
  type TelemetryBatchInput,
  type TelemetryBatchOptions as CoreBatchOptions,
  type TelemetryBatchResult,
} from "@raceiq/telemetry-core/processor/batch";
import { getGameParser } from "./routing";
import { ACC_LAP_DETECTOR_POLICY } from "@raceiq/game-acc/lap-policy";
import { AMS2_LAP_DETECTOR_POLICY } from "@raceiq/game-ams2/lap-policy";
import { F1_2025_LAP_DETECTOR_POLICY } from "@raceiq/game-f1-2025/lap-policy";
import { FM_2023_LAP_DETECTOR_POLICY } from "@raceiq/game-fm-2023/lap-policy";
import { IRACING_LAP_DETECTOR_POLICY } from "@raceiq/game-iracing/lap-policy";
import { LMU_LAP_DETECTOR_POLICY } from "@raceiq/game-lmu/lap-policy";
import { DEFAULT_LAP_DETECTOR_POLICY, type LapDetectorPolicy } from "@raceiq/telemetry-core/processor/lap-policy";

export type {
  TelemetryBatchBootstrap,
  TelemetryBatchFrame,
  TelemetryBatchInput,
  TelemetryBatchLap,
  TelemetryBatchResult,
  TelemetryBatchSession,
} from "@raceiq/telemetry-core/processor/batch";
export type TelemetryBatchOptions = Omit<CoreBatchOptions, "parser">;

const LAP_DETECTOR_POLICIES: Partial<Record<GameId, LapDetectorPolicy>> = {
  "f1-2025": F1_2025_LAP_DETECTOR_POLICY,
  "fm-2023": FM_2023_LAP_DETECTOR_POLICY,
  acc: ACC_LAP_DETECTOR_POLICY,
  iracing: IRACING_LAP_DETECTOR_POLICY,
  ams2: AMS2_LAP_DETECTOR_POLICY,
  lmu: LMU_LAP_DETECTOR_POLICY,
};

export function batchLapPolicy(gameId: GameId): LapDetectorPolicy {
  return LAP_DETECTOR_POLICIES[gameId] ?? DEFAULT_LAP_DETECTOR_POLICY;
}

/** Native parser composition root; batch lifecycle and policy live in telemetry-core. */
export function processTelemetryBatch(gameId: GameId, frames: readonly TelemetryBatchInput[], options: TelemetryBatchOptions = {}): Promise<TelemetryBatchResult> {
  return processBatch(gameId, frames, { ...options, parser: getGameParser(gameId), policies: { [gameId]: batchLapPolicy(gameId), ...options.policies } });
}
