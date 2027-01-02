import { m } from "@raceiq/client-platform/messages";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import type { ReactNode } from "react";
import { EngineerVoiceControls, EngineerWakeHint } from "../radio/EngineerVoiceControls";
import { useSharedEngineerVoice } from "../radio/useEngineerVoice";
import { MicrophoneSetting } from "./MicrophoneSetting";
import { TalkKeySetting } from "./TalkKeySetting";

/** The model choice belongs to the settings package, which supplies it. */
export function EngineerQuestionSettings({ modelSetting }: { modelSetting: ReactNode }) {
  const voice = useSharedEngineerVoice();
  return <div className="space-y-9">
    {modelSetting}
    <SettingGroup title={m.race_engineer_settings_voice_title()}>
      <SettingRow id="voice-mode" label={m.ai_voice_mode()} help={<><p>{m.race_engineer_voice_mode_hint()}</p><EngineerWakeHint /></>} stacked>
        <EngineerVoiceControls voice={voice} />
      </SettingRow>
      <MicrophoneSetting />
      <TalkKeySetting />
    </SettingGroup>
  </div>;
}
