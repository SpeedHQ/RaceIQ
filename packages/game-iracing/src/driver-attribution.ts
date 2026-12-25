import type { NativeDriverActor } from "@raceiq/shared/driver-attribution";
import { iracingDriverAttributionCapability } from "@raceiq/game-iracing-metadata/driver-attribution";
import { parseIRacingDriverUserId } from "@raceiq/capture-formats/iracing/session-info";

let parsedSessionInfo: string | null = null;
let parsedActorId: string | null = null;

/** SessionInfo repeats unchanged on every frame, and parsing its YAML per frame dominates import time. */
function actorIdFor(sessionInfo: string): string | null {
  if (sessionInfo !== parsedSessionInfo) {
    parsedActorId = parseIRacingDriverUserId(sessionInfo);
    parsedSessionInfo = sessionInfo;
  }
  return parsedActorId;
}

/** Extract active native SessionInfo UserID; missing or malformed evidence stays absent. */
export function iracingActorFromSessionInfo(
  sessionInfo: string,
  sessionId: string,
  observedAtMs: number,
  clockDomain: string,
): NativeDriverActor | null {
  const actorId = actorIdFor(sessionInfo);
  if (!actorId || !sessionId || !clockDomain || !Number.isFinite(observedAtMs) || observedAtMs < 0) return null;
  return {
    gameId: "iracing",
    source: iracingDriverAttributionCapability.source,
    actorId,
    bindingScope: "installation",
    sessionId,
    clockDomain,
    observedAtMs,
  };
}
