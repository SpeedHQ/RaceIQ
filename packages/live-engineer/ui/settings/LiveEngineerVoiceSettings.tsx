import { LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS, LIVE_ENGINEER_CALLOUT_LANGUAGES, resolveCalloutLanguage, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { useEffect, useRef, useState } from "react";
import type { LiveEngineerSettingsPatch } from "../../contracts/ui-host";
import { Button, Input, SearchSelect, useMessages, useSaveSettings, useSettings } from "../bindings";
import { useLiveEngineerEngineInstall, useLiveEngineerEngineStatus } from "../engine";
import { useLiveEngineerTtsStatus } from "../tts";
import { useLiveEngineerVoiceActions, useLiveEngineerVoices, voiceErrorMessage } from "../voices";

const CALLOUT_LANGUAGE_NAMES: Record<LiveEngineerCalloutLanguage, string> = {
  en: "English",
  de: "Deutsch",
  fr: "Français",
  it: "Italiano",
  es: "Español",
  pt: "Português",
  nl: "Nederlands",
};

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
  const engine = useLiveEngineerEngineStatus(true);
  const install = useLiveEngineerEngineInstall();
  const engineData = engine.data;
  const engineInstalling = install.isPending || engineData?.state === "installing";
  const engineError = install.error ? install.error.message : engineData?.error;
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
    <div className="space-y-1">
      <label htmlFor="live-engineer-callout-language" className="block">{m.live_engineer_callout_language()}</label>
      <SearchSelect
        id="live-engineer-callout-language"
        ariaLabel={m.live_engineer_callout_language()}
        value={displaySettings.liveEngineerCalloutLanguage}
        onChange={(value) => {
          const setting = LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS.find((candidate) => candidate === value);
          if (setting) save({ liveEngineerCalloutLanguage: setting });
        }}
        options={[
          { value: "default", label: m.live_engineer_callout_language_default({ language: CALLOUT_LANGUAGE_NAMES[resolveCalloutLanguage("default", displaySettings.language ?? "en")] }) },
          ...LIVE_ENGINEER_CALLOUT_LANGUAGES.map((language) => ({ value: language, label: CALLOUT_LANGUAGE_NAMES[language] })),
        ]}
      />
      <p className="text-xs text-app-text-muted">{m.live_engineer_callout_language_hint()}</p>
    </div>
    <div className="space-y-2">
      <div className="space-y-1">
        <label htmlFor="pocket-tts-path" className="block">{m.live_engineer_tts_path()}</label>
        <Input id="pocket-tts-path" value={path} placeholder="pocket-tts" onChange={(event) => setPath(event.target.value)} onBlur={commitPath} onKeyDown={(event) => { if (event.key === "Enter") commitPath(); }} />
        <p className="text-xs text-app-text-muted">{m.live_engineer_tts_path_hint()}</p>
      </div>
      {engineData && engineData.state !== "installed" && <div className="space-y-2">
        {engineData.state === "unsupported"
          ? <p role="status">{m.live_engineer_engine_unsupported()}</p>
          : <>
            <p role="status">{engineInstalling ? m.live_engineer_engine_installing() : m.live_engineer_engine_missing()}</p>
            <Button variant="outline" size="sm" disabled={engineInstalling} onClick={() => install.mutate()}>{engineInstalling ? m.live_engineer_engine_installing() : m.live_engineer_engine_install()}</Button>
          </>}
        {engineError && !engineInstalling && engineData.state !== "unsupported" && <p role="alert" className="text-status-danger">{m.live_engineer_engine_error({ error: engineError })}</p>}
      </div>}
      {data?.state === "ready" && <p role="status">{m.live_engineer_tts_status_ready()}</p>}
      {data?.state === "unavailable" && <p role="alert" className="text-status-danger">{m.live_engineer_tts_status_unavailable({ reason: data.detail ?? data.reason })}</p>}
      {(!data || data.state === "starting") && <p role="status">{m.live_engineer_tts_status_starting()}</p>}
    </div>
    <div className="space-y-2">
      <label htmlFor="live-engineer-voice" className="block">{m.live_engineer_voice_select()}</label>
      <div className="flex gap-2">
        <SearchSelect
          id="live-engineer-voice"
          ariaLabel={m.live_engineer_voice_select()}
          value={voices.data?.selectedVoiceId ?? ""}
          disabled={!voices.data || actions.select.isPending}
          onChange={(voiceId) => { if (voiceId !== voices.data?.selectedVoiceId) actions.select.mutate(voiceId); }}
          options={voiceList.map((voice) => ({ value: voice.voiceId, label: voice.gender ? `${voice.displayName} · ${voice.gender === "female" ? m.live_engineer_voice_gender_female() : m.live_engineer_voice_gender_male()}` : voice.displayName }))}
          className="min-w-0 flex-1"
        />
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
