import { useEffect, useRef, useState } from "react";
import type { LiveEngineerSettingsPatch } from "../../contracts/ui-host";
import { Button, Input, useMessages, useSaveSettings, useSettings } from "../bindings";
import { useLiveEngineerTtsStatus } from "../tts";
import { useLiveEngineerVoiceActions, useLiveEngineerVoices, voiceErrorMessage } from "../voices";

export function LiveEngineerVoiceSettings() {
  const m = useMessages();
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const status = useLiveEngineerTtsStatus(true);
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
  const voices = useLiveEngineerVoices();
  const actions = useLiveEngineerVoiceActions();
  const fileRef = useRef<HTMLInputElement>(null);
  const [voiceName, setVoiceName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const voiceList = voices.data?.voices ?? [];
  const selectedVoice = voiceList.find((voice) => voice.voiceId === voices.data?.selectedVoiceId);
  const voiceFailure = actions.upload.error ?? actions.select.error ?? actions.remove.error ?? voices.error;
  const adding = actions.upload.isPending;
  const addVoice = () => {
    if (!file) return;
    actions.upload.mutate({ file, name: voiceName.trim() }, {
      onSuccess: () => {
        setFile(null);
        setVoiceName("");
        if (fileRef.current) fileRef.current.value = "";
      },
    });
  };
  return <div className="space-y-4 rounded border border-app-border p-4 text-sm">
    <p className="font-medium">{m.live_engineer_voice_title()}</p>
    <div className="space-y-2">
      <div className="space-y-1">
        <label htmlFor="pocket-tts-path" className="block">{m.live_engineer_tts_path()}</label>
        <Input id="pocket-tts-path" value={path} placeholder="pocket-tts" onChange={(event) => setPath(event.target.value)} onBlur={commitPath} onKeyDown={(event) => { if (event.key === "Enter") commitPath(); }} />
        <p className="text-xs text-app-text-muted">{m.live_engineer_tts_path_hint()}</p>
      </div>
      {data?.state === "ready" && <p role="status">{m.live_engineer_tts_status_ready()}</p>}
      {data?.state === "unavailable" && <p role="alert" className="text-status-danger">{m.live_engineer_tts_status_unavailable({ reason: data.detail ?? data.reason })}</p>}
      {(!data || data.state === "starting") && <p role="status">{m.live_engineer_tts_status_starting()}</p>}
    </div>
    <div className="space-y-2">
      <label htmlFor="live-engineer-voice" className="block">{m.live_engineer_voice_select()}</label>
      <div className="flex gap-2">
        <select id="live-engineer-voice" className="h-9 min-w-0 flex-1 rounded border border-app-border bg-transparent px-2" value={voices.data?.selectedVoiceId ?? ""} disabled={!voices.data || actions.select.isPending} onChange={(event) => actions.select.mutate(event.target.value)}>
          {voiceList.map((voice) => <option key={voice.voiceId} value={voice.voiceId}>{voice.displayName}</option>)}
        </select>
        {selectedVoice?.source === "custom" && <Button variant="outline" size="sm" disabled={actions.remove.isPending} onClick={() => actions.remove.mutate(selectedVoice.voiceId)}>{m.live_engineer_voice_delete()}</Button>}
      </div>
      <p className="font-medium">{m.live_engineer_voice_add()}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input ref={fileRef} type="file" accept="audio/*" aria-label={m.live_engineer_voice_file()} className="min-w-0 flex-1" disabled={adding} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        <Input value={voiceName} maxLength={40} placeholder={m.live_engineer_voice_name()} aria-label={m.live_engineer_voice_name()} className="w-44" disabled={adding} onChange={(event) => setVoiceName(event.target.value)} />
        <Button variant="outline" size="sm" disabled={adding || !file || !voiceName.trim()} onClick={addVoice}>{adding ? m.live_engineer_voice_adding() : m.live_engineer_voice_button()}</Button>
      </div>
      <p className="text-xs text-app-text-muted">{m.live_engineer_voice_hint()}</p>
      {voiceFailure && <p role="alert" className="text-status-danger">{voiceErrorMessage(m, voiceFailure)}</p>}
    </div>
    {saveError && <p role="alert" className="text-status-danger">{m.settings_radio_save_failed()}</p>}
  </div>;
}
