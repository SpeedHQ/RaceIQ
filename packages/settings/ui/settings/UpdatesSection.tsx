import { client } from "@raceiq/client-platform/rpc/platform-client";
import { telemetryStore, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { fetchVersion } from "../rpc";
import { ReleaseNotes } from "../ReleaseNotes";
import { Button } from "@raceiq/client-ui/button";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { ProcessingMaintenance } from "@raceiq/sessions-page/ui";
import { LiveEngineerVoiceUpdateCard } from "@raceiq/live-engineer/ui";
import { useState } from "react";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
export function UpdatesSection() {
  const updateAvailable = useTelemetryStore((s) => s.updateAvailable);
  const updateProgress = useTelemetryStore((s) => s.updateProgress);
  const versionInfo = useTelemetryStore((s) => s.versionInfo);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(false);
  const [voicePackCheckRequest, setVoicePackCheckRequest] = useState(0);

  const handleCheck = async () => {
    setChecking(true);
    setError(false);
    setVoicePackCheckRequest((request) => request + 1);
    try {
      const checkResponse = await client.api.update.check.$post();
      if (!checkResponse.ok) throw new Error(`update check failed: ${checkResponse.status}`);
      // Refetch version info into TanStack Store
      telemetryStore.actions.setVersionInfo(await fetchVersion());
    } catch {
      setError(true);
    } finally {
      setChecking(false);
    }
  };

  const handleInstall = async () => {
    if (versionInfo?.updatesDisabled) return;
    setError(false);
    telemetryStore.actions.setUpdateProgress({ stage: "downloading", percent: 0 });
    try {
      const response = await client.api.update.apply.$post();
      if (!response.ok) throw new Error(`update apply failed: ${response.status}`);
    } catch {
      setError(true);
      telemetryStore.actions.setUpdateProgress(null);
    }
  };

  const showUpdate = versionInfo?.updateAvailable || !!updateAvailable;
  const latestVersion = versionInfo?.latest ?? updateAvailable;
  const currentVersion = versionInfo?.current;
  const stage = updateProgress?.stage ?? null;
  const percent = updateProgress?.percent ?? 0;


  return (
    <div className="space-y-9">
      <div className="space-y-4">
        <SettingRow
          id="check-updates"
          label={m.updates_check_button()}
          help={<>
            {currentVersion && <p>{m.updates_current_version()} <span className="tabular-nums text-app-text">{currentVersion}</span></p>}
            {versionInfo?.lastChecked && <p>{m.updates_last_checked()} {parseUtcTimestamp(versionInfo.lastChecked).toLocaleString(getLocale())}</p>}
          </>}
        >
          {!stage && (
            <Button onClick={handleCheck} disabled={checking} variant="outline" className="!rounded-full">
              {checking ? m.label_checking() : m.updates_check_button()}
            </Button>
          )}
        </SettingRow>
        {error && <p className="text-app-detail text-status-danger" role="alert">{m.update_failed()}</p>}
        {stage && (
          <div className="space-y-3 rounded-lg bg-app-card-raised p-4 text-app-subtext font-medium text-app-text">
            {stage === "downloading" && (
              <>
                <p>{m.updates_downloading()} {percent}%</p>
                <div className="h-2 overflow-hidden rounded-full bg-app-progress-track">
                  <div className="h-full rounded-full bg-app-accent transition-all duration-300" style={{ width: `${percent}%` }} />
                </div>
              </>
            )}
            {stage === "installing" && <p className="animate-pulse">{m.label_running_installer()}</p>}
            {stage === "reconnecting" && <p className="animate-pulse">{m.updates_reconnecting()}</p>}
            {stage === "complete" && <p className="text-status-success">{m.updates_complete()}</p>}
          </div>
        )}
        {!stage && showUpdate && latestVersion && (
          <div className="space-y-3 rounded-lg bg-app-card-raised p-4">
            <p className="text-app-subtext font-medium text-app-text">{m.updates_available()} v{latestVersion}</p>
            {versionInfo?.updatesDisabled ? (
              versionInfo.externalUpdateUrl ? (
                <a className="text-app-detail text-status-warning underline underline-offset-2" href={versionInfo.externalUpdateUrl} target="_blank" rel="noreferrer">
                  {m.updates_external_download()}
                </a>
              ) : (
                <p className="text-app-detail text-app-text-secondary">{m.updates_docker_managed()}</p>
              )
            ) : (
              <Button onClick={handleInstall} className="!rounded-full">{m.label_install_update()}</Button>
            )}
          </div>
        )}
        {!stage && versionInfo?.checked && !showUpdate && <p className="text-app-detail text-app-text-secondary">{m.updates_up_to_date()}</p>}
      </div>

      <LiveEngineerVoiceUpdateCard checkRequest={voicePackCheckRequest} />

      {!stage && versionInfo?.newReleases?.map((release) => (
        <SettingGroup key={release.version} title={`v${release.version}`} description={release.date && <ReleaseDate date={release.date} />}>
          <ReleaseNotes notes={release.notes} />
        </SettingGroup>
      ))}

      {!stage && versionInfo?.currentReleaseNotes && (
        <SettingGroup title={`${m.updates_current_release()} (v${versionInfo.current})`} description={versionInfo.currentReleaseDate && <ReleaseDate date={versionInfo.currentReleaseDate} />}>
          <ReleaseNotes notes={versionInfo.currentReleaseNotes} />
        </SettingGroup>
      )}

      <SettingGroup id="lap-detection"><ProcessingMaintenance /></SettingGroup>
    </div>
  );
}

function ReleaseDate({ date }: { date: string }) {
  return <>{m.updates_released()} {new Date(date).toLocaleDateString(getLocale(), { year: "numeric", month: "short", day: "numeric" })}</>;
}
