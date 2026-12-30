import { client } from "@raceiq/client-platform/rpc/platform-client";
import { telemetryStore, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { isClosingStage, updateStore, useUpdate } from "@raceiq/client-platform/stores/update";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { fetchVersion } from "../rpc";
import { ReleaseNotes } from "../ReleaseNotes";
import { ReleaseNotesDialog } from "../updates/ReleaseNotesDialog";
import { UpdateAction, UpdateStatus, updateTitle } from "../updates/UpdateDetails";
import { GamePackList } from "./GamePackList";
import { Button } from "@raceiq/client-ui/button";
import { SettingGroup, SettingRow } from "@raceiq/client-ui/setting-row";
import { ProcessingMaintenance } from "@raceiq/sessions-page/ui";
import { LiveEngineerVoiceUpdateCard } from "@raceiq/live-engineer/ui";
import { useState } from "react";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
export function UpdatesSection() {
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
      updateStore.actions.setError(null);
    } catch {
      setError(true);
    } finally {
      setChecking(false);
    }
  };

  const update = useUpdate();
  const updating = update !== null && (update.stage === "downloading" || isClosingStage(update.stage));
  const currentVersion = versionInfo?.current;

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
          {!updating && (
            <Button onClick={handleCheck} disabled={checking} variant="outline" className="!rounded-full">
              {checking ? m.label_checking() : m.updates_check_button()}
            </Button>
          )}
        </SettingRow>
        {error && <p className="text-app-detail text-status-danger" role="alert">{m.update_failed()}</p>}
        {update && (
          <div className="space-y-4 rounded-lg bg-app-card-raised p-4">
            <p className="text-app-subtext font-medium text-app-text">
              {updateTitle(update)} <span className="tabular-nums">{update.stage === "downloading" ? `${update.percent}%` : `v${update.version}`}</span>
            </p>
            <UpdateStatus update={update} />
            <div className="flex flex-wrap gap-2">
              <UpdateAction update={update} />
              <ReleaseNotesDialog update={update} />
            </div>
          </div>
        )}
        {versionInfo?.checked && !update && <p className="text-app-detail text-app-text-secondary">{m.updates_up_to_date()}</p>}
      </div>

      <GamePackList />

      <LiveEngineerVoiceUpdateCard checkRequest={voicePackCheckRequest} />

      {versionInfo?.currentReleaseNotes && (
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
