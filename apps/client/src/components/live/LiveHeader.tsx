import type { ReactNode } from "react";
import { SessionTypeBadge } from "@raceiq/client-ui/session-type-badge";
import { TyreCompoundIcon } from "@raceiq/client-ui/TyreCompoundIcon";
import { useCarName } from "@raceiq/client-platform/hooks/catalog-queries";
import { useTrackName } from "@raceiq/client-platform/hooks/track-queries";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { formatClock } from "@raceiq/overlays/timing-common";
import { getGame } from "@raceiq/shared/games/registry";

const COMPOUND_NAMES = {
  soft: m.strategy_compound_soft,
  medium: m.strategy_compound_medium,
  hard: m.strategy_compound_hard,
  wet: m.strategy_compound_wet,
};

function Stat({ label, value, places }: { label: string; value: ReactNode; places?: number }) {
  return (
    <div className="flex items-baseline gap-2">
      <dt className="text-app-body text-app-text-secondary">{label}</dt>
      <dd className="text-app-visualization-value leading-none font-semibold tabular-nums" style={places ? { minWidth: `${places}ch` } : undefined}>{value}</dd>
    </div>
  );
}

function useLapCount(view: LiveTelemetryView) {
  const { raceLapsRemaining, raceLapsRemainingSource } = useTelemetryStore((state) => state.pit) ?? {};
  const lapNumber = view.timing.lapNumber === undefined ? undefined : view.timing.lapNumber + 1 - (getGame(view.simulator).telemetry.lapNumberBase ?? 1);
  // Forza sends no race length, so it comes from the lap counter on screen through the pit estimate.
  const screenTotalLaps = view.simulator === "fm-2023" && lapNumber !== undefined && raceLapsRemainingSource === "laps" && raceLapsRemaining ? lapNumber + raceLapsRemaining - 1 : undefined;
  const totalLaps = view.simulator === "f1-2025" ? view.timing.totalLaps : screenTotalLaps;
  return { lapNumber, totalLaps };
}

function LiveStats({ view }: { view: LiveTelemetryView }) {
  const { racePosition } = view.timing;
  const practiceTimeLeftS = useTelemetryStore((state) => state.telemetryFrame?.context.practiceTimeLeftS);
  const tireCompound = useTelemetryStore((state) => state.telemetryFrame?.context.tireCompound);
  const timeLeftS = view.timing.timeLeftS ?? practiceTimeLeftS;
  const { lapNumber, totalLaps } = useLapCount(view);
  return (
    <dl className="flex max-w-full shrink-0 flex-wrap gap-x-[clamp(14px,2cqw,34px)] gap-y-1">
      <Stat label={m.label_position()} value={racePosition === undefined || racePosition <= 0 ? "—" : `P${racePosition}`} places={3} />
      <Stat label={m.race_lap()} value={`${lapNumber ?? "—"}${totalLaps && totalLaps > 0 ? `/${totalLaps}` : ""}`} places={totalLaps ? 5 : 2} />
      {tireCompound && <Stat label={m.label_tires()} value={<TyreCompoundIcon compound={tireCompound} name={COMPOUND_NAMES[tireCompound]()} />} />}
      {timeLeftS !== undefined && <Stat label={m.overlays_timing_session_time_left()} value={formatClock(timeLeftS)} places={7} />}
    </dl>
  );
}

export function LiveHeading({ view }: { view: LiveTelemetryView }) {
  const sessionTrackId = useTelemetryStore((state) => state.serverStatus?.currentSession?.trackId);
  const runRoute = useTelemetryStore((state) => state.telemetryFrame?.context.runRoute);
  const { data: circuitName } = useTrackName(view.identity.trackId ?? sessionTrackId);
  const { data: carName } = useCarName(view.identity.carId);
  const trackName = runRoute ? `${runRoute.mapName} · ${runRoute.routeName}` : circuitName;
  const title = trackName || getGame(view.simulator).displayName;
  return (
    <>
      {/* One line high: a car name that does not fit wraps out of sight as a whole. */}
      <div className="flex h-[38px] min-w-0 flex-1 basis-64 flex-wrap items-baseline gap-x-4 overflow-hidden @max-[767px]/workspace:h-auto @max-[767px]/workspace:basis-full">
        <div className="flex max-w-full min-w-0 items-baseline gap-x-3">
          <h1 title={title} className="min-w-0 truncate text-app-visualization-emphasis leading-[38px] font-semibold tracking-tight @max-[767px]/workspace:whitespace-normal">{title}</h1>
          <SessionTypeBadge type={typeof view.session.type === "string" ? view.session.type : undefined} />
        </div>
        {carName && <p title={carName} className="shrink-0 text-app-body leading-[38px] whitespace-nowrap text-app-text-secondary @max-[767px]/workspace:hidden">{carName}</p>}
      </div>
      <LiveStats view={view} />
    </>
  );
}
