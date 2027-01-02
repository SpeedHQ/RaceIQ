import { m } from "@raceiq/client-platform/messages";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { EngineerVoiceMode, EngineerVoiceSwitch, EngineerWakeHint } from "../radio/EngineerVoiceControls";
import { useSharedEngineerVoice } from "../radio/useEngineerVoice";
import { MicrophoneSetting } from "./MicrophoneSetting";
import { TalkKeySetting } from "./TalkKeySetting";

export function EngineerTalkSettings() {
  const voice = useSharedEngineerVoice();
  return <SettingGroup title={m.race_engineer_settings_talk_title()} description={m.race_engineer_settings_talk_desc()}>
    <EngineerVoiceSwitch voice={voice} />
    <SettingRow id="voice-mode" label={m.ai_voice_mode()} help={<><p>{m.race_engineer_voice_mode_hint()}</p><EngineerWakeHint /></>} stacked>
      <EngineerVoiceMode />
    </SettingRow>
    <MicrophoneSetting />
    <TalkKeySetting />
  </SettingGroup>;
}
