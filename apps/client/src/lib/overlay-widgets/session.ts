import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import { hasSemantic, isFiniteNumber, isPositiveInteger, readSemantic, readSeconds } from "./timing-common";

export type SessionProjection =
  | { state: "unsupported" }
  | {
    state: "live";
    /** Native session type text, shown as reported. */
    sessionType: string | undefined;
    timeLeftS: number | undefined;
    lapsRemaining: number | undefined;
    totalLaps: number | undefined;
    lapNumber: number | undefined;
  };

const REMAINING_CHANNELS = ["timing.session-time-left-ms", "timing.session-time-remain", "session.laps-remaining", "timing.total-laps"] as const;

export function projectSession(schema: LiveTelemetrySchemaMessageV1, frame: LiveTelemetryFrameMessageV1): SessionProjection {
  if (!REMAINING_CHANNELS.some((id) => hasSemantic(schema, id))) return { state: "unsupported" };
  const type = readSemantic(schema, frame, "session.session-type");
  const timeLeftMs = readSeconds(schema, frame, "timing.session-time-left-ms");
  const timeRemain = readSeconds(schema, frame, "timing.session-time-remain");
  const timeLeftS = [timeLeftMs, timeRemain].find((value) => value !== undefined && value >= 0);
  const lapsRemaining = readSemantic(schema, frame, "session.laps-remaining");
  const totalLaps = readSemantic(schema, frame, "timing.total-laps");
  const lapNumber = readSemantic(schema, frame, "timing.lap-number");
  return {
    state: "live",
    sessionType: typeof type === "string" && type.trim() ? type : undefined,
    timeLeftS,
    lapsRemaining: isFiniteNumber(lapsRemaining) && lapsRemaining >= 0 ? lapsRemaining : undefined,
    totalLaps: isPositiveInteger(totalLaps) ? totalLaps : undefined,
    lapNumber: isPositiveInteger(lapNumber) ? lapNumber : undefined,
  };
}
