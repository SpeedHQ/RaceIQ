import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";

interface LapTimesProps {
  view: LiveTelemetryView;
  sectors?: LiveSectorData | null;
}

const firstPositive = (...values: Array<number | undefined>): number | undefined =>
  values.find((value): value is number => value !== undefined && value > 0);

const liveProjectionLap = (sectors: LiveSectorData | null | undefined): number | undefined => {
  if (!sectors || !Number.isFinite(sectors.estimatedLap) || sectors.estimatedLap <= 0 || !Number.isFinite(sectors.deltaToBest)) return undefined;
  return sectors.estimatedLap;
};

const deltaColorClass = (delta: number | undefined): string => {
  if (delta === undefined || delta <= 0) return "text-(--delta-gain)";
  return delta < 1 ? "text-(--delta-focus)" : "text-(--delta-loss)";
};

const formatLapOrDash = (seconds: number | undefined): string => seconds === undefined ? "--:--.---" : formatLapTime(seconds);
const formatDelta = (delta: number | undefined): string => delta === undefined ? "--:--.---" : `${delta <= 0 ? "" : "+"}${delta.toFixed(3)}`;

/**
 * LapTimes — Reusable canonical lap timing display showing current, last, best, and delta.
 */
export function LapTimes({ view, sectors }: LapTimesProps) {
  const { timing } = view;
  const lastLap = firstPositive(timing.lastLapS, sectors?.lastLapTime);
  const bestLap = firstPositive(timing.bestLapS, sectors?.bestLapTime);
  const currentLap = timing.currentLapS;
  const estimatedLap = liveProjectionLap(sectors);
  const hasLiveProjection = estimatedLap !== undefined;
  const deltaToBest = hasLiveProjection ? sectors!.deltaToBest : undefined;
  const deltaColor = deltaColorClass(deltaToBest);

  return (
    <div className="space-y-1">
      <div className="flex gap-3">
        <div className="w-fit">
          <div className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.telemetry_current()}</div>
          <div className="text-3xl font-mono font-bold text-app-text tabular-nums leading-none">{formatLapOrDash(currentLap)}</div>
        </div>
        <div className="w-fit">
          <div className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.telemetry_est_lap()}</div>
          <div className="text-3xl font-mono font-bold text-app-text tabular-nums leading-none">{formatLapOrDash(estimatedLap)}</div>
        </div>
        <div className="w-fit">
          <div className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.label_delta()}</div>
          <div className={`text-3xl font-mono font-bold tabular-nums leading-none ${deltaToBest === undefined ? "text-app-text-dim" : deltaColor}`}>
            {formatDelta(deltaToBest)}
          </div>
        </div>
      </div>
      <div className="flex gap-3">
        <div className="w-fit">
          <div className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.telemetry_last()}</div>
          <div className="text-xl font-mono font-bold text-app-text tabular-nums leading-none">{formatLapOrDash(lastLap)}</div>
        </div>
        <div className="w-fit">
          <div className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.label_best()}</div>
          <div className="text-xl font-mono font-bold text-(--lap-pace-best) tabular-nums leading-none">{formatLapOrDash(bestLap)}</div>
        </div>
      </div>
    </div>
  );
}
