import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { useLiveEngineerVoicePackStatus } from "../voice-pack";
import { useLiveEngineerVoices } from "../voices";

function Calls({ name, enabled, voice, lines }: { name: string; enabled: boolean; voice?: string; lines: readonly string[] }) {
  const source = voice ? `${voice}, ${name}` : m.ob_preview_radio_needs_pack({ name });
  return (
    <div className="min-h-24">
      <p className="text-app-subtext text-app-text-secondary">{enabled ? source : m.ob_preview_radio_role_off({ name })}</p>
      {enabled && (
        <ul className="mt-3 flex flex-wrap gap-2.5">
          {lines.map((line) => <li key={line} className={`rounded-[1.25rem] rounded-bl-md bg-app-selected px-4 py-2.5 text-xl leading-[1.3] font-medium @min-[640px]/onboarding:px-5 @min-[640px]/onboarding:py-3 @min-[640px]/onboarding:text-2xl ${voice ? "text-app-text" : "text-app-text-secondary"}`}>{line}</li>)}
        </ul>
      )}
    </div>
  );
}

/** Example radio calls for what is turned on, in the chosen voice. */
export function LiveEngineerRadioPreview() {
  const { displaySettings: { radioRaceEngineerEnabled, radioSpotterEnabled } } = useSettings({ enabled: false });
  const hasPack = Boolean(useLiveEngineerVoicePackStatus(true).data?.installedVersion);
  const voices = useLiveEngineerVoices().data;
  const voice = hasPack ? voices?.voices.find(({ voiceId }) => voiceId === voices.selectedVoiceId)?.displayName : undefined;
  if (!radioRaceEngineerEnabled && !radioSpotterEnabled) {
    return (
      <div>
        <strong className="block text-4xl leading-[1.1] font-semibold tracking-tight text-app-text @min-[640px]/onboarding:text-5xl">{m.ob_preview_radio_off()}</strong>
        <p className="mt-2.5 text-lg text-app-text-secondary">{m.ob_preview_radio_off_desc()}</p>
      </div>
    );
  }
  return (
    <div className="grid gap-9">
      <Calls name={m.settings_radio_race_engineer()} enabled={radioRaceEngineerEnabled} voice={voice} lines={[m.ob_preview_radio_opponent()]} />
      <Calls name={m.settings_radio_spotter()} enabled={radioSpotterEnabled} voice={voice} lines={[m.ob_preview_radio_car_left(), m.ob_preview_radio_still_there(), m.ob_preview_radio_clear_left()]} />
    </div>
  );
}
