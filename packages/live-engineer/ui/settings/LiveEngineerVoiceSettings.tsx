import { useEffect, useState } from "react";
import type { LiveEngineerSettingsPatch } from "../../contracts/ui-host";
import { Input, NativeSelect, useMessages, useSaveSettings, useSettings } from "../bindings";
import { useLiveEngineerTtsStatus } from "../tts";

export function LiveEngineerVoiceSettings() {
  const m = useMessages();
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const liveTts = displaySettings.raceEngineerVoice === "live-tts";
  const status = useLiveEngineerTtsStatus(liveTts);
  const [path, setPath] = useState(displaySettings.pocketTtsPath);
  const [saveError, setSaveError] = useState(false);
  useEffect(() => setPath(displaySettings.pocketTtsPath), [displaySettings.pocketTtsPath]);
  const save = (patch: LiveEngineerSettingsPatch) => {
    setSaveError(false);
    saveSettings.mutate(patch, { onError: () => setSaveError(true) });
  };
  const commitPath = () => {
    const next = path.trim();
    if (next !== displaySettings.pocketTtsPath) save({ pocketTtsPath: next });
  };
  const data = status.data;
  return <div className="space-y-4 rounded border border-app-border p-4 text-sm">
    <p className="font-medium">{m.live_engineer_voice_title()}</p>
    <div className="space-y-1">
      <label htmlFor="race-engineer-voice" className="block">{m.live_engineer_voice_source()}</label>
      <NativeSelect id="race-engineer-voice" value={displaySettings.raceEngineerVoice} onChange={(event) => save({ raceEngineerVoice: event.target.value === "live-tts" ? "live-tts" : "clips" })}>
        <option value="clips">{m.live_engineer_voice_source_clips()}</option>
        <option value="live-tts">{m.live_engineer_voice_source_live_tts()}</option>
      </NativeSelect>
    </div>
    {liveTts && <div className="space-y-2">
      <div className="space-y-1">
        <label htmlFor="pocket-tts-path" className="block">{m.live_engineer_tts_path()}</label>
        <Input id="pocket-tts-path" value={path} placeholder="pocket-tts" onChange={(event) => setPath(event.target.value)} onBlur={commitPath} onKeyDown={(event) => { if (event.key === "Enter") commitPath(); }} />
        <p className="text-xs text-app-text-muted">{m.live_engineer_tts_path_hint()}</p>
      </div>
      {data?.state === "ready" && <p role="status">{m.live_engineer_tts_status_ready()}</p>}
      {data?.state === "unavailable" && <p role="alert" className="text-status-danger">{m.live_engineer_tts_status_unavailable({ reason: data.detail ?? data.reason })}</p>}
      {(!data || data.state === "starting" || data.state === "disabled") && <p role="status">{m.live_engineer_tts_status_starting()}</p>}
    </div>}
    {saveError && <p role="alert" className="text-status-danger">{m.settings_radio_save_failed()}</p>}
  </div>;
}
