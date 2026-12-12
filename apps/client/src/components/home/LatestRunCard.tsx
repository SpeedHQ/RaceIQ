import { Flag, Gauge, Timer } from "lucide-react";
import type { DashboardRecentSession } from "@raceiq/shared/racing/sessions/dashboard";
import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import { ProcessingStatus } from "@/components/ProcessingStatus";
import { CompactTrackOutline, formatDistance, formatDuration, type CarImage, type TrackOutlineData } from "@/components/SessionRecap";
import { STUDIO_CAR_IMAGE_CLASS } from "@/hooks/dashboard-cars";
import { formatLapTime } from "@/lib/format";
import { m } from "@/paraglide/messages";
import { getLocale } from "@/paraglide/runtime";

type Run = NonNullable<DashboardRecentSession["run"]>;

/** One AC EVO free-roam run: a single timed route, so it is shown as a run rather than a session recap. */
export function LatestRunCard({ session, run, carName, outlineData, carImage, processing, processingLoading, onRefreshProcessing }: {
  session: DashboardRecentSession;
  run: Run;
  carName: string;
  outlineData?: TrackOutlineData;
  carImage?: CarImage;
  processing: ProcessingMetadata | undefined;
  processingLoading: boolean;
  onRefreshProcessing: () => void;
}) {
  return (
    <div data-free-roam-run={run.kind} className="recap-cinematic @container relative isolate flex min-w-0 flex-col gap-3 overflow-hidden">
      <ProcessingStatus processing={processing} loading={processingLoading} onRefresh={onRefreshProcessing} className="relative z-10" />
      {carImage && <img aria-hidden="true" src={carImage.url} alt="" onError={(event) => { event.currentTarget.style.display = "none"; }} className={`pointer-events-none absolute top-0 h-32 w-2/3 @max-sm:opacity-35 ${carImage.studio ? `right-0 ${STUDIO_CAR_IMAGE_CLASS}` : "-right-4 object-contain object-right [mask-image:linear-gradient(to_right,transparent,black_35%)]"}`} />}
      <div className="relative flex min-h-20 min-w-0 flex-col justify-center gap-3">
        <div className="relative min-w-0 max-w-[65%] @max-sm:max-w-full">
          <div className="flex items-center gap-3">
            <CompactTrackOutline outlineData={outlineData} />
            <div className="min-w-0 break-words text-app-heading font-semibold leading-tight text-app-text">{run.routeName}</div>
          </div>
          <div className="mt-2 flex items-start gap-2 text-app-subtext text-app-text-secondary">
            <span className="shrink-0 rounded border border-app-accent/30 bg-app-accent/10 px-2 py-0.5 text-app-label font-semibold uppercase text-app-accent">{session.gameId}</span>
            <span className="break-words">{carName}</span>
          </div>
          <div className="mt-2 text-app-label text-app-text-muted">{parseUtcTimestamp(session.createdAt).toLocaleString(getLocale())} · {run.kind === "time-attack" ? m.sessions_activity_time_attack() : m.sessions_activity_sprint_race()}</div>
        </div>
      </div>
      <div className="relative flex min-w-0 flex-col gap-3">
        <div className="grid min-w-0 gap-2 @md:grid-cols-[1.65fr_3fr]">
          <div className="recap-best-lap min-w-0 p-2.5">
            <div className="recap-label">{m.label_time()}</div>
            <div className={`recap-best-time mt-2 whitespace-nowrap font-mono font-semibold tabular-nums leading-none ${run.isValid ? "" : "line-through opacity-60"}`} title={run.isValid ? undefined : m.review_invalid_lap()}>{formatLapTime(run.lapTime)}</div>
          </div>
          <div className="grid min-w-0 grid-cols-3 gap-2">
            {Array.from({ length: 3 }, (_, index) => {
              const time = run.sectorTimes[index];
              return <div key={index} className="recap-sector min-w-0 p-2">
                <div className="recap-label">S{index + 1}</div>
                <div className="mt-2 font-mono text-app-subtext font-semibold tabular-nums @2xl:text-app-heading text-app-text">{time != null && time > 0 ? time.toFixed(3) : "—"}</div>
              </div>;
            })}
          </div>
        </div>
        <div className="recap-footer grid min-w-0 grid-cols-2 gap-x-3 gap-y-3 p-2.5 @md:grid-cols-3">
          <div className="flex min-w-0 items-center gap-2"><Flag aria-hidden="true" className="size-5 shrink-0 text-app-text-muted" /><div><div className="text-app-label text-app-text-muted">{m.review_status()}</div><div className={`font-mono text-app-subtext font-semibold ${run.isValid ? "text-app-text" : "text-status-warning"}`}>{run.isValid ? m.sessions_cleanup_valid() : m.review_invalid_lap()}</div></div></div>
          <div className="flex min-w-0 items-center gap-2"><Gauge aria-hidden="true" className="size-5 shrink-0 text-app-text-muted" /><div><div className="text-app-label text-app-text-muted">{m.recap_distance()}</div><div className="font-mono text-app-subtext font-semibold tabular-nums text-app-text">{run.distanceM > 0 ? formatDistance(run.distanceM) : "—"}</div></div></div>
          <div className="flex min-w-0 items-center gap-2"><Timer aria-hidden="true" className="size-5 shrink-0 text-app-text-muted" /><div><div className="text-app-label text-app-text-muted">{m.recap_time_on_track()}</div><div className="font-mono text-app-subtext font-semibold tabular-nums text-app-text">{formatDuration(run.lapTime)}</div></div></div>
        </div>
      </div>
    </div>
  );
}
