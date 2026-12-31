import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { LapPacePanel } from "@raceiq/overlays/lap-pace-panel";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";
import { LiveCard } from "./LiveCard";

const recordedLap = (native: number | undefined, timed: number | undefined): string =>
  formatLapTime([native, timed].find((value): value is number => value !== undefined && value > 0) ?? 0);

export function PaceCard({ view, sectors }: { view: LiveTelemetryView; sectors: LiveSectorData | null }) {
  return (
    <LiveCard title={m.laptime_title()}>
      <dl className="flex gap-10 tabular-nums">
        <div><dt className="text-app-subtext text-app-text-secondary">{m.label_last()}</dt><dd className="text-app-visualization-value font-semibold">{recordedLap(view.timing.lastLapS, sectors?.lastLapTime)}</dd></div>
        <div><dt className="text-app-subtext text-app-text-secondary">{m.label_best()}</dt><dd className="text-app-visualization-value font-semibold text-(--lap-pace-best)">{recordedLap(view.timing.bestLapS, sectors?.bestLapTime)}</dd></div>
      </dl>
      <div className="mt-4 min-h-38 [&>section]:border-0 [&>section]:p-0"><LapPacePanel /></div>
    </LiveCard>
  );
}
