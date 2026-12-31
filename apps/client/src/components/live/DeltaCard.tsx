import { DotNumber } from "@raceiq/client-ui/dot-number";
import { m } from "@raceiq/client-platform/messages";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { LiveTrackMap } from "@raceiq/overlays/live-track-map";
import type { LiveSectorData } from "@raceiq/shared/racing/live/types";

function deltaColor(delta: number): string {
  if (delta <= 0) return "text-(--delta-gain)";
  return delta < 1 ? "text-(--delta-focus)" : "text-(--delta-loss)";
}

function lapClock(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return "—";
  const tenths = Math.floor(seconds * 10);
  return `${Math.floor(tenths / 600)}:${((tenths % 600) / 10).toFixed(1).padStart(4, "0")}`;
}

function LapClock({ label, seconds }: { label: string; seconds: number | undefined }) {
  return (
    <div className="grid gap-1.5">
      <dt className="text-app-text-secondary">{label}</dt>
      <dd className="live-delta-time h-[1em] leading-none"><DotNumber value={lapClock(seconds)} /></dd>
    </div>
  );
}

export function DeltaCard({ view, sectors }: { view: LiveTelemetryView; sectors: LiveSectorData | null }) {
  const estimatedLap = sectors && sectors.estimatedLap > 0 ? sectors.estimatedLap : undefined;
  const delta = sectors?.deltaReference && estimatedLap !== undefined && Number.isFinite(sectors.deltaToBest) ? sectors.deltaToBest : undefined;
  return (
    <section data-area="delta" className="flex gap-5 rounded-app-card bg-app-card px-[22px] py-[18px] @max-[767px]/workspace:flex-col">
      <div className="live-delta flex min-h-0 min-w-0 flex-[1.7] flex-col justify-between">
        <h2 className="font-medium text-app-text-secondary">{sectors?.deltaReference === "last" ? m.live_delta_to_last() : m.live_delta_to_best()}</h2>
        <p data-testid="live-delta" className={`live-delta-value flex h-[1em] items-end leading-none ${delta === undefined ? "text-app-text-muted" : deltaColor(delta)}`}>
          {delta === undefined ? <span className="live-delta-time self-center"><DotNumber value="—" /></span> : <DotNumber value={`${delta > 0 ? "+" : "−"}${Math.abs(delta).toFixed(2)}`} />}
        </p>
        <dl className="flex justify-between gap-5">
          <LapClock label={m.telemetry_current()} seconds={view.timing.currentLapS} />
          <LapClock label={m.telemetry_est_lap()} seconds={estimatedLap} />
        </dl>
      </div>
      <div className="min-h-0 min-w-0 flex-1"><LiveTrackMap view={view} embedded /></div>
    </section>
  );
}
