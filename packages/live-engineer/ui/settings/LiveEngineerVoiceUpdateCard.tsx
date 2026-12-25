import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { AlertTriangle, ArrowUpCircle, Loader2 } from "lucide-react";
import { useEffect } from "react";
import { Button } from "@raceiq/client-ui/button";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { VoicePackDownloadProgress } from "./VoicePackDownloadProgress";
import { useLiveEngineerVoicePackCheckAll, useLiveEngineerVoicePackUpdateAll, useLiveEngineerVoicePacks } from "../voice-pack";

export function LiveEngineerVoiceUpdateCard({ checkRequest = 0 }: { checkRequest?: number }) {
  const enabled = useFeatureFlag("liveSpotterEngineer");
  const collection = useLiveEngineerVoicePacks(enabled);
  const checkAll = useLiveEngineerVoicePackCheckAll();
  const { mutate: runCheckAll } = checkAll;
  const updateAll = useLiveEngineerVoicePackUpdateAll();
  const { displaySettings } = useSettings();
  const locale = displaySettings.language ?? "en";
  useEffect(() => {
    if (enabled && checkRequest > 0) runCheckAll();
  }, [checkRequest, enabled, runCheckAll]);
  const data = collection.data;
  if (!enabled || !data) return null;
  const installed = data.packs.filter((pack) => pack.installedVersion);
  const latestVersion = data.latestVersion;
  const updating = updateAll.isPending || data.packs.some((pack) => pack.installing);
  const outdated = installed.some((pack) => pack.updateAvailable || pack.state === "update-required");
  const installedVersion = installed[0]?.installedVersion;
  const status = updating ? m.live_engineer_package_installing()
    : checkAll.isPending ? m.live_engineer_package_status_checking()
    : installed.length === 0 ? m.live_engineer_package_status_missing()
    : outdated ? m.live_engineer_package_status_update()
    : data.lastChecked ? m.live_engineer_package_status_ready()
    : m.live_engineer_package_never_checked();
  return <div className={`space-y-2 rounded-lg border p-4 text-sm ${outdated || updating ? "border-app-accent/30 bg-app-accent/5" : "border-app-border"}`}>
    <div className="flex items-center gap-3">
      <ArrowUpCircle className={`size-5 shrink-0 ${outdated || updating ? "text-app-accent" : "text-app-text-muted"}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium text-app-text">
          {installedVersion ? m.live_engineer_package_card_title({ version: installedVersion }) : m.live_engineer_package_card_title_unversioned()}
        </p>
        <p className="text-app-text-muted">{status}</p>
        {data.lastChecked && <p className="text-xs text-app-text-muted">
          {m.live_engineer_package_last_checked({ time: new Date(data.lastChecked).toLocaleString(locale) })}
        </p>}
      </div>
      {(outdated || updating) && latestVersion && <Button size="sm" disabled={updating} onClick={() => updateAll.mutate()}>
        {updating ? <><Loader2 className="size-3.5 animate-spin" aria-hidden />{m.live_engineer_package_installing()}</> : m.live_engineer_package_update_to({ version: latestVersion })}
      </Button>}
    </div>
    {data.download && <VoicePackDownloadProgress
      download={data.download}
      label={new Intl.DisplayNames([locale], { type: "language" }).of(data.download.language) ?? data.download.language}
      locale={locale}
    />}
    {data.updateError && !updating && <p role="alert" className="flex items-center gap-2 text-status-warning"><AlertTriangle className="size-4 shrink-0" aria-hidden />{m.live_engineer_package_check_failed()}</p>}
    {updateAll.isError && !updating && <p role="alert" className="flex items-center gap-2 text-status-danger"><AlertTriangle className="size-4 shrink-0" aria-hidden />{m.live_engineer_package_error()}</p>}
  </div>;
}
