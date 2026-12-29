import { LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS, LIVE_ENGINEER_CALLOUT_LANGUAGES, resolveCalloutLanguage, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { useState } from "react";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { Button } from "@raceiq/client-ui/button";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { useLiveEngineerEngineInstall, useLiveEngineerEngineStatus } from "../engine";
import { useLiveEngineerTtsStatus } from "../tts";
import { useLiveEngineerCalloutLanguage, useLiveEngineerVoiceActions, useLiveEngineerVoices, voiceErrorMessage } from "../voices";
import { useLiveEngineerVoicePackInstallLanguage, useLiveEngineerVoicePacks } from "../voice-pack";
import { VoicePackDownloadProgress } from "./VoicePackDownloadProgress";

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
  const { displaySettings } = useSettings();
  const saveSettings = useSaveSettings();
  const status = useLiveEngineerTtsStatus(true);
  const [saveError, setSaveError] = useState(false);
  const save = (patch: Partial<DisplaySettings>) => {
    setSaveError(false);
    saveSettings.mutate(patch, { onError: () => setSaveError(true) });
  };
  const data = status.data;
  const engine = useLiveEngineerEngineStatus(true);
  const install = useLiveEngineerEngineInstall();
  const engineData = engine.data;
  const engineInstalling = install.isPending || engineData?.state === "installing";
  const engineError = install.error ? install.error.message : engineData?.error;
  const voices = useLiveEngineerVoices();
  const actions = useLiveEngineerVoiceActions();
  const voiceList = voices.data?.voices ?? [];
  const selectedVoice = voiceList.find((voice) => voice.voiceId === voices.data?.selectedVoiceId);
  const voiceFailure = actions.select.error ?? actions.remove.error ?? voices.error;
  const calloutLanguage = useLiveEngineerCalloutLanguage();
  const packs = useLiveEngineerVoicePacks(true).data;
  const installPack = useLiveEngineerVoicePackInstallLanguage();
  const calloutPack = packs?.packs.find((pack) => pack.language === calloutLanguage);
  const calloutDownload = packs?.download?.language === calloutLanguage ? packs.download : null;
  const calloutInstalling = Boolean(calloutPack?.installing) || calloutDownload !== null || (installPack.isPending && installPack.variables === calloutLanguage);
  const packInstalling = installPack.isPending || Boolean(packs?.download) || Boolean(packs?.packs.some((pack) => pack.installing));
  const languageInstalled = (language: LiveEngineerCalloutLanguage) => !packs || packs.packs.some((pack) => pack.language === language && pack.installedVersion !== null);
  const languageOption = (value: string, label: string, language: LiveEngineerCalloutLanguage) => {
    if (languageInstalled(language)) return { value, label };
    const installingThis = packs?.download?.language === language || (installPack.isPending && installPack.variables === language);
    return {
      value,
      label,
      disabled: true,
      action: <Button variant="outline" size="sm" disabled={packInstalling} onClick={() => installPack.mutate(language)}>
        {installingThis ? m.live_engineer_package_installing() : m.live_engineer_package_install()}
      </Button>,
    };
  };
  const defaultLanguage = resolveCalloutLanguage("default", displaySettings.language ?? "en");
  return <SettingGroup title={m.live_engineer_voice_title()}>
    <div className="space-y-2">
      <SettingRow id="callout-language" htmlFor="live-engineer-callout-language" label={m.live_engineer_callout_language()} help={m.live_engineer_callout_language_hint()}>
        <SearchSelect
          id="live-engineer-callout-language"
          className="w-65 max-w-full"
          ariaLabel={m.live_engineer_callout_language()}
          value={displaySettings.liveEngineerCalloutLanguage}
          onChange={(value) => {
            const setting = LIVE_ENGINEER_CALLOUT_LANGUAGE_SETTINGS.find((candidate) => candidate === value);
            if (setting && languageInstalled(resolveCalloutLanguage(setting, displaySettings.language ?? "en"))) save({ liveEngineerCalloutLanguage: setting });
          }}
          options={[
            languageOption("default", m.live_engineer_callout_language_default({ language: CALLOUT_LANGUAGE_NAMES[defaultLanguage] }), defaultLanguage),
            ...LIVE_ENGINEER_CALLOUT_LANGUAGES.map((language) => languageOption(language, CALLOUT_LANGUAGE_NAMES[language], language)),
          ]}
        />
        {calloutPack && !calloutPack.installedVersion && <Button variant="outline" className="!rounded-full" disabled={calloutInstalling} onClick={() => installPack.mutate(calloutLanguage)}>
          {calloutInstalling ? m.live_engineer_package_installing() : m.live_engineer_package_install()}
        </Button>}
      </SettingRow>
      {calloutDownload && <VoicePackDownloadProgress download={calloutDownload} label={CALLOUT_LANGUAGE_NAMES[calloutLanguage]} locale={displaySettings.language ?? "en"} />}
      {saveError && <p role="alert" className="text-app-detail text-status-danger">{m.settings_radio_save_failed()}</p>}
    </div>
    <div className="space-y-2 text-app-detail text-app-text-secondary">
      {engineData && engineData.state !== "installed" && <div className="space-y-2">
        {engineData.state === "unsupported"
          ? <p role="status">{m.live_engineer_engine_unsupported()}</p>
          : <>
            <p role="status">{engineInstalling ? m.live_engineer_engine_installing() : m.live_engineer_engine_missing()}</p>
            <Button variant="outline" className="!rounded-full" disabled={engineInstalling} onClick={() => install.mutate()}>{engineInstalling ? m.live_engineer_engine_installing() : m.live_engineer_engine_install()}</Button>
          </>}
        {engineError && !engineInstalling && engineData.state !== "unsupported" && <p role="alert" className="text-status-danger">{m.live_engineer_engine_error({ error: engineError })}</p>}
      </div>}
      {data?.state === "ready" && <p role="status">{m.live_engineer_tts_status_ready()}</p>}
      {data?.state === "unavailable" && <p role="alert" className="text-status-danger">{m.live_engineer_tts_status_unavailable({ reason: data.detail ?? data.reason })}</p>}
      {(!data || data.state === "starting") && <p role="status">{m.live_engineer_tts_status_starting()}</p>}
    </div>
    <div className="space-y-2">
      <SettingRow id="engineer-voice" htmlFor="live-engineer-voice" label={m.live_engineer_voice_select()}>
        <SearchSelect
          id="live-engineer-voice"
          ariaLabel={m.live_engineer_voice_select()}
          value={voices.data?.selectedVoiceId ?? ""}
          disabled={!voices.data || actions.select.isPending}
          onChange={(voiceId) => { if (voiceId !== voices.data?.selectedVoiceId) actions.select.mutate(voiceId); }}
          options={voiceList.map((voice) => ({ value: voice.voiceId, label: voice.gender ? `${voice.displayName} · ${voice.gender === "female" ? m.live_engineer_voice_gender_female() : m.live_engineer_voice_gender_male()}` : voice.displayName }))}
          className="w-65 max-w-full"
        />
        {selectedVoice?.source === "custom" && <Button variant="destructive-outline" className="!rounded-full" disabled={actions.remove.isPending} onClick={() => actions.remove.mutate(selectedVoice.voiceId)}>{m.live_engineer_voice_delete()}</Button>}
      </SettingRow>
      {voiceFailure && <p role="alert" className="text-app-detail text-status-danger">{voiceErrorMessage(voiceFailure)}</p>}
    </div>
  </SettingGroup>;
}
