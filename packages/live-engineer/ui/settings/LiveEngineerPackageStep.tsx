import { Button } from "@raceiq/client-ui/button";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { useLiveEngineerVoicePackMutation, useLiveEngineerVoicePackStatus } from "../voice-pack";
import { useLiveEngineerCalloutLanguage } from "../voices";

export function LiveEngineerPackageStep() {
  const status = useLiveEngineerVoicePackStatus(true);
  const install = useLiveEngineerVoicePackMutation("install");
  const busy = install.isPending || status.data?.installing;
  const { displaySettings } = useSettings({ enabled: false });
  const language = useLiveEngineerCalloutLanguage();
  const languageName = new Intl.DisplayNames([displaySettings.language ?? "en"], { type: "language" }).of(language) ?? language;
  return <div className="space-y-3">
    <h2 className="text-sm font-semibold text-app-text">{m.live_engineer_package_title()}</h2>
    <p className="text-sm text-app-text-muted">{m.live_engineer_package_description()}</p>
    {status.isError && <p role="alert" className="text-sm text-status-danger">{m.live_engineer_package_error()}</p>}
    {status.data && <p className="text-sm text-app-text-muted">{status.data.state === "ready" ? m.live_engineer_package_language_installed({ language: languageName, version: status.data.installedVersion ?? "—" }) : m.live_engineer_package_language_required({ language: languageName, version: status.data.requiredVersion })}</p>}
    {install.error && <p role="alert" className="text-sm text-status-danger">{m.live_engineer_package_error()}</p>}
    <div className="flex gap-2">
      {status.data?.state !== "ready" && <Button size="sm" disabled={busy || status.isPending} onClick={() => install.mutate()}>{busy ? m.live_engineer_package_installing() : m.live_engineer_package_install()}</Button>}
      {status.isError && <Button size="sm" variant="outline" disabled={busy} onClick={() => void status.refetch()}>{m.label_retry()}</Button>}
    </div>
  </div>;
}
