import type { LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import type { LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";

export function isVoicePackReady(query: { data?: Pick<LiveEngineerVoicePackStatus, "state">; isError: boolean }): boolean {
  return query.data?.state === "ready" && !query.isError;
}

export function isRadioFamilyEnabled(
  family: LiveEngineerVoiceLineMessageV3["family"] | undefined,
  settings: { radioSpotterEnabled: boolean; radioRaceEngineerEnabled: boolean },
): boolean {
  if (family === undefined) return false;
  return family === "spotter" ? settings.radioSpotterEnabled : settings.radioRaceEngineerEnabled;
}
