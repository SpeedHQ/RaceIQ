import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { m } from "@raceiq/client-platform/messages";
import type { useLiveEngineerVoiceActions, useLiveEngineerVoices } from "../voices";

/** Chooses the voice for all radio calls. */
export function LiveEngineerVoiceSelect({ voices, select, unavailable = false, describedBy }: {
  voices: ReturnType<typeof useLiveEngineerVoices>["data"];
  select: ReturnType<typeof useLiveEngineerVoiceActions>["select"];
  unavailable?: boolean;
  describedBy?: string;
}) {
  const selected = unavailable ? "" : voices?.selectedVoiceId ?? "";
  return (
    <SearchSelect
      id="live-engineer-voice"
      ariaLabel={m.live_engineer_voice_select()}
      aria-describedby={describedBy}
      value={selected}
      disabled={unavailable || !voices || select.isPending}
      onChange={(voiceId) => { if (voiceId !== selected) select.mutate(voiceId); }}
      options={(voices?.voices ?? []).map((voice) => ({ value: voice.voiceId, label: voice.gender ? `${voice.displayName} · ${voice.gender === "female" ? m.live_engineer_voice_gender_female() : m.live_engineer_voice_gender_male()}` : voice.displayName }))}
      className="w-65 max-w-full"
    />
  );
}
