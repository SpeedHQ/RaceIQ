import type { LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";

export function usesLiveVoice(
  line: Pick<LiveEngineerVoiceLineMessageV3, "family" | "text"> | null | undefined,
  raceEngineerVoice: "clips" | "live-tts",
): boolean {
  return raceEngineerVoice === "live-tts" && line != null && line.family !== "spotter" && Boolean(line.text);
}
