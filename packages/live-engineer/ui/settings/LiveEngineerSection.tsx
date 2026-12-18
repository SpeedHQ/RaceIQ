import { useFeatureFlag } from "@raceiq/runtime-config/feature-flags-react";
import { Button, useMessages, useSettings } from "../bindings";
import { useLiveEngineerCalloutLanguage } from "../voices";
import { LiveEngineerVoiceSettings } from "./LiveEngineerVoiceSettings";
import { RadioModal } from "../radio/RadioModal";
import { useLiveEngineerVoicePackMutation, useLiveEngineerVoicePackStatus } from "../voice-pack";

export function LiveEngineerSection() {
  const m = useMessages();
  const enabled = useFeatureFlag("liveSpotterEngineer");
  const status = useLiveEngineerVoicePackStatus(enabled);
  const check = useLiveEngineerVoicePackMutation("check");
  const install = useLiveEngineerVoicePackMutation("install");
  const language = useLiveEngineerCalloutLanguage();
  const { displaySettings } = useSettings();
  const languageName = new Intl.DisplayNames([displaySettings.language ?? "en"], { type: "language" }).of(language) ?? language;
  const busy = check.isPending || install.isPending || status.data?.installing;
  const error = check.error ?? install.error ?? (status.isError ? status.error : null) ?? status.data?.updateError;
  if (!enabled) return null;
  return <section className="space-y-5">
    <div><h2 className="mb-1 text-lg font-semibold text-app-text">{m.label_live_engineer()}</h2>
      <p className="text-sm text-app-text-muted">{m.live_engineer_package_description()}</p></div>
    <div className="space-y-2 rounded border border-app-border p-4 text-sm">
      <p>{m.live_engineer_package_language({ language: languageName })}</p>
      <p>{m.live_engineer_package_installed({ version: status.data?.installedVersion ?? "—" })}</p>
      <p>{m.live_engineer_package_required({ version: status.data?.requiredVersion ?? "—" })}</p>
      <p>{m.live_engineer_package_latest({ version: status.data?.latestVersion ?? "—" })}</p>
      {status.data && <p>{m.live_engineer_package_contract({ engine: String(status.data.installedEngineVersion ?? "—"), language: status.data.installedLanguage ?? "—" })}</p>}
      {status.data && <p>{m.live_engineer_package_required_contract({ engine: String(status.data.requiredEngineVersion), language: status.data.language })}</p>}
      {status.data?.lastChecked && <p>{m.live_engineer_package_last_checked({ time: new Date(status.data.lastChecked).toLocaleString() })}</p>}
      {(status.isPending || check.isPending) && <p role="status">{m.radio_voice_pack_checking()}</p>}
      {install.isPending && <p role="status">{m.live_engineer_package_installing()}</p>}
      {!busy && !error && status.data?.state === "ready" && status.data.lastChecked && !status.data.updateAvailable && <p role="status">{m.live_engineer_package_up_to_date()}</p>}
      {error && <p role="alert" className="text-status-danger">{m.live_engineer_package_error()}</p>}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => check.mutate()}>{m.live_engineer_package_check()}</Button>
        <Button disabled={busy || (!status.data?.updateAvailable && status.data?.state === "ready")} onClick={() => install.mutate()}>{status.data?.state === "ready" ? m.live_engineer_package_update() : m.live_engineer_package_install()}</Button>
      </div>
    </div>
    <LiveEngineerVoiceSettings />
    <RadioModal />
  </section>;
}
