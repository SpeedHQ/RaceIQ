import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

const RACE_SESSION = /(^|[-_ ])race/;

/** Null when the game does not name the session. */
export function isRaceSession({ f1, iracing, lmu, acc }: TelemetryPacket): boolean | null {
  const type = f1?.sessionType ?? iracing?.sessionType ?? lmu?.sessionType ?? acc?.acEvo?.sessionType ?? acc?.sessionType;
  return type && type !== "unknown" ? RACE_SESSION.test(type.toLowerCase()) : null;
}
