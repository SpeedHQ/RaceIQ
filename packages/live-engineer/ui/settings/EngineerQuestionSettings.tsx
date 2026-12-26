import { m } from "@raceiq/client-platform/messages";
import type { ReactNode } from "react";
import { EngineerVoiceMode, EngineerWakeHint } from "../radio/EngineerVoiceControls";
import { TalkKeySetting } from "./TalkKeySetting";

/** The model choice belongs to the settings package, which supplies it. */
export function EngineerQuestionSettings({ modelSetting }: { modelSetting: ReactNode }) {
  return <div className="space-y-6">
    {modelSetting}
    <section aria-labelledby="race-engineer-voice-title" className="space-y-4">
      <h3 id="race-engineer-voice-title" className="font-medium">{m.race_engineer_settings_voice_title()}</h3>
      <div className="space-y-1">
        <EngineerVoiceMode />
        <p className="text-xs text-app-text-muted">{m.race_engineer_voice_mode_hint()}</p>
        <EngineerWakeHint />
      </div>
      <TalkKeySetting />
    </section>
  </div>;
}
