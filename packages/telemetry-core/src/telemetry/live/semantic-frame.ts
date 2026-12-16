import type { GameId } from "@raceiq/shared/games/ids";
import type { ResolvedValue, TelemetryTimestamp } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveTelemetryFrameMessageV1 } from "@raceiq/shared/telemetry/live/contracts";

export interface LiveResolvedSemanticFrame {
  simulator: GameId;
  sessionId: number | null;
  streamId: string;
  sequence: number;
  observedAt: TelemetryTimestamp;
  ids: readonly string[];
  values: readonly ResolvedValue<unknown>[];
  opponentSource?: LiveTelemetryFrameMessageV1["context"]["opponentSource"];
}
