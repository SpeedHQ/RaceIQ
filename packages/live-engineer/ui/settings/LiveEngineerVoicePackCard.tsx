import { useFeatureFlag } from "@raceiq/client-platform/hooks/feature-flags";
import { LIVE_ENGINEER_CALLOUT_LANGUAGES, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import type { LiveEngineerVoicePackStatus } from "@raceiq/live-engineer-core/audio-package";
import { AlertTriangle, ArrowUpCircle, AudioLines, CheckCircle2, ChevronRight, Download, Loader2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@raceiq/client-ui/button";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { RemoveVoicePackDialog } from "./RemoveVoicePackDialog";
import { formatVoicePackBytes, VoicePackDownloadProgress } from "./VoicePackDownloadProgress";
import { useLiveEngineerCalloutLanguage } from "../voices";
import {
  useLiveEngineerVoicePackCheckAll,
  useLiveEngineerVoicePackInstallLanguage,
  useLiveEngineerVoicePackRemove,
  useLiveEngineerVoicePackUpdateAll,
  useLiveEngineerVoicePacks,
} from "../voice-pack";

type Phase = "installing" | "checking" | "missing" | "outdated" | "update" | "ready";

export function LiveEngineerVoicePackCard({ allLanguages = false }: { allLanguages?: boolean }) {
  const enabled = useFeatureFlag("liveSpotterEngineer");
  const collection = useLiveEngineerVoicePacks(enabled);
  const checkAll = useLiveEngineerVoicePackCheckAll();
  const install = useLiveEngineerVoicePackInstallLanguage();
  const updateAll = useLiveEngineerVoicePackUpdateAll();
  const remove = useLiveEngineerVoicePackRemove();
  const activeLanguage = useLiveEngineerCalloutLanguage();
  const { displaySettings } = useSettings();
  const locale = displaySettings.language ?? "en";
  const [removeTarget, setRemoveTarget] = useState<LiveEngineerCalloutLanguage | null>(null);
  const data = collection.data;
  const packs = data?.packs ?? [];
  const installed = packs.filter((pack) => pack.installedVersion);
  const checking = collection.isPending || checkAll.isPending;
  const installing = install.isPending || updateAll.isPending || packs.some((pack) => pack.installing);
  const busy = checking || installing || remove.isPending;
  const failed = Boolean(checkAll.error ?? install.error ?? updateAll.error ?? (collection.isError ? collection.error : null) ?? data?.updateError);
  if (!enabled) return null;
  const languageName = (language: string) => new Intl.DisplayNames([locale], { type: "language" }).of(language) ?? language;
  const phase = overallPhase(packs, installed, activeLanguage, updateAll.isPending || packs.some((pack) => pack.installing), checking);
  const badge = badgeFor(phase);
  const installedVersion = lowestInstalledVersion(installed);
  const latestVersion = data?.latestVersion ?? null;
  const version = installedVersion ?? latestVersion;
  const checkedAt = data?.lastChecked ? relativeTime(data.lastChecked, locale) : null;
  const sample = installed[0] ?? packs[0];
  const retry = () => install.error && install.variables ? install.mutate(install.variables) : updateAll.error ? updateAll.mutate() : checkAll.mutate();
  const rows = allLanguages
    ? LIVE_ENGINEER_CALLOUT_LANGUAGES.map((language) => ({ language, pack: installed.find((pack) => pack.language === language) ?? null }))
    : installed.map((pack) => ({ language: pack.language, pack }));
  return <div className="overflow-hidden rounded-lg border border-app-border text-sm">
    <div className="flex items-start gap-3 p-4">
      <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-app-surface-alt text-app-text-muted"><AudioLines className="size-5" aria-hidden /></div>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium text-app-text">{version ? m.live_engineer_package_card_title({ version }) : m.live_engineer_package_card_title_unversioned()}</p>
          <span role="status" className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${badge.tone}`}>
            <badge.Icon className={`size-3.5${phase === "installing" || phase === "checking" ? " animate-spin" : ""}`} aria-hidden />{badge.label}
          </span>
        </div>
        <p className="text-xs text-app-text-muted">
          {checkedAt ? <time dateTime={data?.lastChecked ?? undefined} title={new Date(data!.lastChecked!).toLocaleString()}>{m.live_engineer_package_last_checked({ time: checkedAt })}</time> : m.live_engineer_package_never_checked()}
        </p>
      </div>
      {(phase === "update" || phase === "outdated") && <Button size="sm" disabled={busy} onClick={() => updateAll.mutate()}>
        {latestVersion ? m.live_engineer_package_update_to({ version: latestVersion }) : m.live_engineer_package_update()}
      </Button>}
    </div>
    {failed && !busy && <div role="alert" className="flex items-center gap-2 border-t border-status-danger/30 bg-status-danger/10 px-4 py-2.5 text-status-danger">
      <AlertTriangle className="size-4 shrink-0" aria-hidden /><p className="flex-1">{m.live_engineer_package_check_failed()}</p>
      <Button size="sm" variant="outline" onClick={retry}>{m.label_retry()}</Button>
    </div>}
    {remove.isError && !remove.isPending && remove.variables && <div role="alert" className="flex items-center gap-2 border-t border-status-danger/30 bg-status-danger/10 px-4 py-2.5 text-status-danger">
      <AlertTriangle className="size-4 shrink-0" aria-hidden /><p className="flex-1">{m.live_engineer_package_remove_failed({ language: languageName(remove.variables) })}</p>
    </div>}
    <ul className="divide-y divide-app-border border-t border-app-border">
      {rows.map(({ language, pack }) => {
        const rowInstalling = Boolean(pack?.installing) || (install.isPending && install.variables === language);
        const removing = remove.isPending && remove.variables === language;
        const inUse = language === activeLanguage;
        const download = data?.download?.language === language ? data.download : null;
        const bytes = pack?.installedBytes ?? (pack ? null : data?.downloadSizes[language] ?? null);
        return <li key={language} className="space-y-2 px-4 py-2.5">
          <div className="flex items-center gap-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <p className="font-medium text-app-text">{languageName(language)}</p>
              {inUse && <span className="rounded-full border border-app-border bg-app-surface-alt px-2 py-0.5 text-xs font-medium text-app-text-muted">{m.live_engineer_package_in_use()}</span>}
              {!pack && <span className="text-xs text-app-text-muted">{m.live_engineer_package_status_missing()}</span>}
              {bytes !== null && !download && <span className="text-xs tabular-nums text-app-text-muted">{formatVoicePackBytes(bytes, locale)}</span>}
            </div>
            {!pack && <Button size="sm" variant="outline" disabled={busy} onClick={() => install.mutate(language)}>
              {rowInstalling ? m.live_engineer_package_installing() : m.live_engineer_package_install()}
            </Button>}
            {pack && !inUse && <Button size="sm" variant="destructive" disabled={busy} onClick={() => setRemoveTarget(language)}>
              {removing ? m.live_engineer_package_removing() : m.live_engineer_package_remove()}
            </Button>}
          </div>
          {download && <VoicePackDownloadProgress download={download} label={languageName(language)} locale={locale} />}
        </li>;
      })}
    </ul>
    {sample && <details className="group border-t border-app-border px-4 py-2.5 text-xs text-app-text-muted">
      <summary className="flex cursor-pointer list-none items-center gap-1 select-none hover:text-app-text"><ChevronRight className="size-3.5 transition-transform group-open:rotate-90" aria-hidden />{m.live_engineer_package_details()}</summary>
      <ul className="mt-2 space-y-1 pl-4.5">
        <li>{m.live_engineer_package_latest({ version: latestVersion ?? "—" })}</li>
        <li>{m.live_engineer_package_required({ version: sample.requiredVersion })}</li>
      </ul>
    </details>}
    <RemoveVoicePackDialog
      languageName={removeTarget ? languageName(removeTarget) : null}
      onCancel={() => setRemoveTarget(null)}
      onConfirm={() => { if (removeTarget) remove.mutate(removeTarget); setRemoveTarget(null); }}
    />
  </div>;
}

function overallPhase(packs: LiveEngineerVoicePackStatus[], installed: LiveEngineerVoicePackStatus[], activeLanguage: LiveEngineerCalloutLanguage, updating: boolean, checking: boolean): Phase {
  if (updating) return "installing";
  if (checking) return "checking";
  if (installed.some((pack) => pack.state === "update-required")) return "outdated";
  if (installed.some((pack) => pack.updateAvailable)) return "update";
  if (!packs.some((pack) => pack.language === activeLanguage && pack.installedVersion)) return "missing";
  return "ready";
}

function badgeFor(phase: Phase) {
  return {
    installing: { label: m.live_engineer_package_installing(), tone: "border-app-accent/30 bg-app-accent/10 text-app-accent", Icon: Loader2 },
    checking: { label: m.live_engineer_package_status_checking(), tone: "border-app-border bg-app-surface-alt text-app-text-muted", Icon: Loader2 },
    missing: { label: m.live_engineer_package_status_missing(), tone: "border-status-warning/30 bg-status-warning/10 text-status-warning", Icon: Download },
    outdated: { label: m.live_engineer_package_status_outdated(), tone: "border-status-warning/30 bg-status-warning/10 text-status-warning", Icon: AlertTriangle },
    update: { label: m.live_engineer_package_status_update(), tone: "border-app-accent/30 bg-app-accent/10 text-app-accent", Icon: ArrowUpCircle },
    ready: { label: m.live_engineer_package_status_ready(), tone: "border-status-success/30 bg-status-success/10 text-status-success", Icon: CheckCircle2 },
  }[phase];
}

function lowestInstalledVersion(installed: LiveEngineerVoicePackStatus[]): string | null {
  let lowest: string | null = null;
  for (const { installedVersion } of installed) {
    if (installedVersion && (lowest === null || installedVersion.localeCompare(lowest, undefined, { numeric: true }) < 0)) lowest = installedVersion;
  }
  return lowest;
}

const RELATIVE_UNITS: [Intl.RelativeTimeFormatUnit, number][] = [["day", 86_400], ["hour", 3_600], ["minute", 60]];

function relativeTime(iso: string, locale: string): string {
  const seconds = (new Date(iso).getTime() - Date.now()) / 1000;
  const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const [unit, size] = RELATIVE_UNITS.find(([, size]) => Math.abs(seconds) >= size) ?? ["second", 1];
  return unit === "second" ? format.format(0, "second") : format.format(Math.round(seconds / size), unit);
}
