import { Button } from "@raceiq/client-ui/button";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { Switch } from "@raceiq/client-ui/switch";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import type { DisplaySettings } from "@raceiq/shared/platform/runtime/display-settings";
import { useEffect, useRef } from "react";
import { useLiveEngineerVoicePackMutation, useLiveEngineerVoicePackStatus } from "../voice-pack";
import { useLiveEngineerCalloutLanguage, useLiveEngineerVoiceActions, useLiveEngineerVoices, voiceErrorMessage } from "../voices";
import { LiveEngineerVoiceSelect } from "./LiveEngineerVoiceSelect";

const PILL = "h-10 !rounded-full px-4.5";

export function LiveEngineerPackageStep() {
  const status = useLiveEngineerVoicePackStatus(true);
  const install = useLiveEngineerVoicePackMutation("install");
  const busy = install.isPending || Boolean(status.data?.installing);
  const { displaySettings } = useSettings({ enabled: false });
  const saveSettings = useSaveSettings();
  const save = (patch: Partial<DisplaySettings>) => saveSettings.mutate(patch);
  const language = useLiveEngineerCalloutLanguage();
  const languageName = new Intl.DisplayNames([displaySettings.language ?? "en"], { type: "language" }).of(language) ?? language;
  const voices = useLiveEngineerVoices();
  const { select } = useLiveEngineerVoiceActions();
  const voiceFailure = select.error ?? voices.error;
  const hasPack = Boolean(status.data?.installedVersion);
  const canChoose = hasPack && Boolean(voices.data);
  const installFocused = useRef(false);
  useEffect(() => {
    if (!canChoose || !installFocused.current) return;
    installFocused.current = false;
    // The install button is gone by now, so keyboard focus moves to the control it unlocked.
    if (document.activeElement === document.body) document.getElementById("live-engineer-voice")?.focus({ preventScroll: true });
  }, [canChoose]);
  const packHelp = status.data && (status.data.state === "ready"
    ? m.live_engineer_package_language_installed({ language: languageName, version: status.data.installedVersion ?? "—" })
    : m.live_engineer_package_language_required({ language: languageName, version: status.data.requiredVersion }));
  return (
    <div className="space-y-5.5">
      <SettingRow id="onboarding-race-engineer" htmlFor="onboarding-race-engineer-enabled" label={m.settings_radio_race_engineer()} help={m.settings_radio_race_engineer_desc()}>
        <Switch id="onboarding-race-engineer-enabled" aria-label={m.settings_radio_race_engineer()} checked={displaySettings.radioRaceEngineerEnabled} onCheckedChange={(radioRaceEngineerEnabled) => save({ radioRaceEngineerEnabled })} />
      </SettingRow>
      <SettingRow id="onboarding-spotter" htmlFor="onboarding-spotter-enabled" label={m.settings_radio_spotter()} help={m.settings_radio_spotter_desc()}>
        <Switch id="onboarding-spotter-enabled" aria-label={m.settings_radio_spotter()} checked={displaySettings.radioSpotterEnabled} onCheckedChange={(radioSpotterEnabled) => save({ radioSpotterEnabled })} />
      </SettingRow>
      {saveSettings.isError && <p role="alert" className="text-app-detail text-status-danger">{m.settings_radio_save_failed()}</p>}
      <SettingRow id="onboarding-voice-pack" label={m.ob_engineer_pack({ language: languageName })} help={packHelp && <span role="status">{packHelp}</span>}>
        {status.isError && <Button variant="outline" className={PILL} disabled={busy} onClick={() => void status.refetch()}>{m.label_retry()}</Button>}
        {status.data?.state !== "ready" && (
          <Button
            variant="outline"
            className={PILL}
            disabled={busy || status.isPending}
            onClick={() => {
              installFocused.current = true;
              install.mutate();
            }}
          >
            {busy ? m.live_engineer_package_installing() : m.live_engineer_package_install()}
          </Button>
        )}
      </SettingRow>
      {(status.isError || install.isError) && <p role="alert" className="text-app-detail text-status-danger">{m.live_engineer_package_error()}</p>}
      <SettingRow id="onboarding-voice" htmlFor="live-engineer-voice" label={m.live_engineer_voice_select()} help={<span id="onboarding-voice-help">{hasPack ? m.ob_engineer_voice_shared() : m.ob_engineer_voice_needs_pack()}</span>}>
        <LiveEngineerVoiceSelect voices={voices.data} select={select} unavailable={!hasPack} describedBy="onboarding-voice-help" />
      </SettingRow>
      {voiceFailure && (
        <div className="flex flex-wrap items-center gap-3">
          <p role="alert" className="text-app-detail text-status-danger">{voiceErrorMessage(voiceFailure)}</p>
          {voices.isError && <Button variant="outline" className={PILL} onClick={() => void voices.refetch()}>{m.label_retry()}</Button>}
        </div>
      )}
    </div>
  );
}
