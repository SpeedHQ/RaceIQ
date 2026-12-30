import { fetchVersion } from "../rpc";
import { m } from "@raceiq/client-platform/messages";
import { SettingRow } from "@raceiq/client-ui/setting-row";
import { useEffect, useState } from "react";

export function AboutSection() {
  const [versionInfo, setVersionInfo] = useState<{
    current: string;
    latest: string | null;
    updateAvailable: boolean;
    checked: boolean;
  } | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    fetchVersion()
      .then(setVersionInfo)
      .catch(() => setLoadError(true));
  }, []);

  return (
    <div className="space-y-6">
      {loadError && <p className="text-app-detail text-status-danger" role="alert">{m.update_failed()}</p>}
      <SettingRow id="version" label={m.about_version()}>
        <span className="text-app-subtext tabular-nums text-app-text-secondary">{versionInfo ? `v${versionInfo.current}` : "—"}</span>
      </SettingRow>
      <SettingRow id="latest-release" label={m.about_latest_release()}>
        <span className="text-app-subtext tabular-nums text-app-text-secondary">{!versionInfo?.checked ? m.label_checking() : versionInfo.latest ? `v${versionInfo.latest}` : m.about_unknown()}</span>
      </SettingRow>
      {versionInfo?.updateAvailable && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-status-warning/10 px-4 py-3 text-app-detail text-status-warning">
          <span>{m.about_update_available()}</span>
          <a href="https://github.com/SpeedHQ/RaceIQ/releases/latest" target="_blank" rel="noreferrer" className="underline underline-offset-2">
            {m.label_download()} v{versionInfo.latest}
          </a>
        </div>
      )}
    </div>
  );
}
