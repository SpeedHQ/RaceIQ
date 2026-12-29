import { cn } from "@raceiq/frontend-pure/class-names";
import { DotNumber } from "@raceiq/client-ui/dot-number";
import type { OverlayConfig } from "../../lib/streaming-config";
import type { OverlayData } from "../../lib/streaming-data";
import { DASH, deltaColor, formatOverlayDelta, formatOverlayFixed, formatOverlayLapTime, OverlayLabel, OverlayMeter, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";
import { m } from "@raceiq/client-platform/messages";

const SHIFT_LIGHTS = 15;
const SHIFT_LIGHT_START = 0.6;
const SHIFT_LIGHT_FLASH = 0.97;
const SHIFT_LIGHT_COLORS = ["var(--severity-nominal)", "var(--severity-caution)", "var(--severity-critical)"] as const;

function ShiftLights({ fraction }: { fraction: number | undefined }) {
  const flashing = fraction !== undefined && fraction >= SHIFT_LIGHT_FLASH;
  return (
    <div aria-hidden="true" className={cn("grid h-2.5 grid-cols-15 gap-1", flashing && "overlay-shift-flash")}>
      {Array.from({ length: SHIFT_LIGHTS }, (_, index) => {
        const threshold = SHIFT_LIGHT_START + (SHIFT_LIGHT_FLASH - SHIFT_LIGHT_START) * (index / (SHIFT_LIGHTS - 1));
        const lit = fraction !== undefined && fraction >= threshold;
        const color = flashing ? "var(--app-accent)" : SHIFT_LIGHT_COLORS[Math.floor(index / 5)];
        return <span key={index} className="bg-app-selected transition-colors duration-75" style={lit ? { backgroundColor: color } : undefined} />;
      })}
    </div>
  );
}

function PedalRow({ label, value, color }: { label: string; value: number | undefined; color: string }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between">
        <OverlayLabel>{label}</OverlayLabel>
        <span className={cn("text-app-detail tabular-nums", value !== undefined && "font-semibold")}>{value === undefined ? DASH : `${Math.round(value)}%`}</span>
      </div>
      <OverlayMeter label={label} value={value} color={color} className="h-2.5" />
    </div>
  );
}

export function DrivingWidget({ data }: { data: OverlayData }) {
  return (
    <OverlayPanel bodyClassName="flex flex-col gap-3 px-3.5 py-3">
      <ShiftLights fraction={data.rpmFraction} />
      <div className="flex min-h-0 flex-1 items-stretch gap-4">
        <div className="flex w-28 shrink-0 flex-col items-center justify-center gap-2 bg-app-card-raised">
          <OverlayLabel>{m.streaming_gear()}</OverlayLabel>
          <div className="text-6xl leading-none" style={data.rpmFraction !== undefined && data.rpmFraction >= SHIFT_LIGHT_FLASH ? { color: "var(--app-accent)" } : undefined}><DotNumber value={String(data.gear ?? DASH)} /></div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col justify-center">
          <div className="flex items-baseline gap-2">
            <DotNumber value={String(data.speed ?? DASH)} className="text-6xl" />
            <span className="text-app-subtext font-medium text-app-text-muted">{data.speedUnit}</span>
          </div>
          <div className="mt-3 flex items-baseline gap-1.5 text-app-heading font-semibold tabular-nums text-app-text-secondary">
            {data.rpm === undefined ? DASH : Math.round(data.rpm).toLocaleString()}
            <span className="text-app-label font-medium text-app-text-muted">{m.streaming_rpm()}</span>
          </div>
        </div>
        <div className="flex w-[30%] max-w-52 shrink-0 flex-col justify-center gap-4">
          <PedalRow label={m.streaming_throttle()} value={data.throttlePct} color="var(--ch-throttle)" />
          <PedalRow label={m.streaming_brake()} value={data.brakePct} color="var(--ch-brake)" />
        </div>
      </div>
    </OverlayPanel>
  );
}

const DELTA_BAR_RANGE_S = 1;

export function TimingWidget({ data }: { data: OverlayData }) {
  const delta = data.deltaToBestS;
  const deltaWidth = delta === undefined ? 0 : Math.min(1, Math.abs(delta) / DELTA_BAR_RANGE_S) * 50;
  return (
    <OverlayPanel bodyClassName="grid h-full grid-cols-[6rem_minmax(0,1fr)_10rem_5.5rem]">
      <div className="flex flex-col justify-center pl-3.5">
        <OverlayLabel>{m.streaming_lap()}</OverlayLabel>
        <div className="mt-1.5 flex h-10 items-end text-app-visualization-emphasis font-semibold leading-none tabular-nums">
          {data.lapNumber ?? DASH}
          {data.totalLaps !== undefined && <span className="text-app-subtext font-medium text-app-text-muted">/{data.totalLaps}</span>}
        </div>
      </div>
      <div className="flex flex-col justify-center px-5">
        <OverlayLabel>{m.streaming_current_time()}</OverlayLabel>
        <DotNumber value={formatOverlayLapTime(data.currentLapS)} className="mt-1.5 text-app-instrument-value" />
      </div>
      <div className="flex flex-col justify-center px-4">
        <OverlayLabel>{m.streaming_delta_to_best()}</OverlayLabel>
        <div className="mt-1.5 flex h-10 flex-col justify-between">
          <div className={cn("text-app-visualization-value leading-none tabular-nums", delta !== undefined && "font-semibold")} style={{ color: deltaColor(delta) }}>{formatOverlayDelta(delta)}</div>
          <div aria-hidden="true" className="relative h-1.5 bg-app-selected">
            <span className="absolute inset-y-0 left-1/2 w-px bg-app-text-muted" />
            {delta !== undefined && delta !== 0 && <span className="absolute inset-y-0 transition-[width] duration-100" style={{ width: `${deltaWidth}%`, backgroundColor: deltaColor(delta), ...(delta < 0 ? { right: "50%" } : { left: "50%" }) }} />}
          </div>
        </div>
      </div>
      <div className="flex flex-col items-end justify-center pr-3.5">
        <OverlayLabel>{m.streaming_position()}</OverlayLabel>
        <div className="mt-1.5 text-app-instrument-value font-semibold leading-none tabular-nums">{data.racePosition === undefined ? DASH : `P${data.racePosition}`}</div>
      </div>
    </OverlayPanel>
  );
}

function LapRow({ label, time, delta, color, headline = false }: { label: string; time: number | undefined; delta?: number; color?: string; headline?: boolean }) {
  return (
    <div className="flex items-center gap-3 px-3.5">
      <OverlayLabel className="w-20 shrink-0">{label}</OverlayLabel>
      {delta !== undefined && <span className="ml-auto text-app-detail font-semibold tabular-nums" style={{ color: deltaColor(delta) }}>{formatOverlayDelta(delta)}</span>}
      <span className={cn("flex min-w-36 justify-end text-app-visualization-value leading-none tabular-nums", time !== undefined && "font-semibold", delta === undefined && "ml-auto")} style={color ? { color } : undefined}>{headline ? <DotNumber value={formatOverlayLapTime(time)} /> : formatOverlayLapTime(time)}</span>
    </div>
  );
}

export function LapsWidget({ data }: { data: OverlayData }) {
  const best = data.bestLapS;
  const lastIsBest = best !== undefined && data.lastLapS !== undefined && Math.abs(data.lastLapS - best) < 0.0005;
  const meta = data.lapNumber === undefined ? undefined : `${m.streaming_lap()} ${data.lapNumber}${data.totalLaps === undefined ? "" : `/${data.totalLaps}`}`;
  return (
    <OverlayPanel title={m.streaming_laps_title()} meta={meta} bodyClassName="grid grid-rows-4 pb-1.5">
      <LapRow label={m.streaming_current_time()} time={data.currentLapS} headline />
      <LapRow label={m.streaming_predicted_lap()} time={data.estimatedLapS} delta={data.deltaToBestS} />
      <LapRow label={m.streaming_last_lap()} time={data.lastLapS} delta={best !== undefined && data.lastLapS !== undefined && !lastIsBest ? data.lastLapS - best : undefined} color={lastIsBest ? "var(--lap-record)" : undefined} />
      <LapRow label={m.streaming_best_lap()} time={best} color="var(--lap-record)" />
    </OverlayPanel>
  );
}

function sectorColor(time: number, best: number | undefined): string {
  if (best === undefined || !(best > 0) || !Number.isFinite(best)) return "var(--app-text)";
  return time <= best + 0.0005 ? "var(--lap-record)" : "var(--delta-loss)";
}

function SectorCell({ sectors, index }: { sectors: NonNullable<OverlayData["sectors"]>; index: number }) {
  const active = index === sectors.current;
  const time = index < sectors.current ? sectors.currentTimes[index] : undefined;
  const best = sectors.bestTimes[index];
  const color = time === undefined ? undefined : sectorColor(time, best);
  return (
    <div className="flex min-w-0 flex-col overflow-hidden bg-app-card-raised">
      <span aria-hidden="true" className="h-1 w-full" style={{ backgroundColor: active ? "var(--app-accent)" : color ?? "var(--app-selected)" }} />
      <div className="flex flex-1 flex-col justify-center gap-1 px-3">
        <OverlayLabel className={cn(active && "text-app-accent")}>{m.streaming_sector({ index: index + 1 })}</OverlayLabel>
        <div className={cn("text-app-visualization-value leading-none tabular-nums", time !== undefined && "font-semibold")} style={{ color }}>{formatOverlayFixed(time, 3)}</div>
        <div className="truncate text-app-label tabular-nums text-app-text-muted">{m.streaming_best_lap()} {formatOverlayFixed(best, 3)}</div>
      </div>
    </div>
  );
}

export function SectorsWidget({ data }: { data: OverlayData }) {
  const sectors = data.sectors;
  return (
    <OverlayPanel title={m.streaming_sectors_title()} meta={data.lapNumber === undefined ? undefined : `${m.streaming_lap()} ${data.lapNumber}`}>
      {data.sectorsDataStatus === "unsupported" ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
        : !sectors ? <OverlayNotice>{m.streaming_sectors_waiting()}</OverlayNotice> : (
          <div className="flex h-full flex-col gap-2 px-3.5 pb-2.5">
            <div className="grid min-h-0 flex-1 gap-2" style={{ gridTemplateColumns: `repeat(${sectors.count}, minmax(0, 1fr))` }}>
              {Array.from({ length: sectors.count }, (_, index) => <SectorCell key={index} sectors={sectors} index={index} />)}
            </div>
            <div className="grid shrink-0 grid-cols-3 gap-2 text-app-label tabular-nums text-app-text-muted">
              <span className="truncate">{m.streaming_current_time()} <span className="text-app-text">{formatOverlayLapTime(data.currentLapS)}</span></span>
              <span className="truncate text-center">{m.streaming_last_lap()} <span className="text-app-text">{formatOverlayLapTime(sectors.lastLapS)}</span></span>
              <span className="truncate text-right">{m.streaming_best_lap()} <span style={{ color: "var(--lap-record)" }}>{formatOverlayLapTime(sectors.bestLapS)}</span></span>
            </div>
          </div>
        )}
    </OverlayPanel>
  );
}

export function DistanceWidget({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const value = data.distanceDrivenM;
  const imperial = unit === "imperial";
  return (
    <OverlayPanel title={m.streaming_distance_title()} bodyClassName="flex items-center justify-between gap-4 px-3.5 pb-3">
      <OverlayStat
        label={m.streaming_distance_since_open()}
        value={value === undefined ? DASH : <DotNumber value={(imperial ? value / 1609.344 : value / 1000).toFixed(2)} />}
        unit={imperial ? "mi" : "km"}
        valueClassName="text-5xl"
      />
      <OverlayStat label={m.streaming_lap()} value={data.lapNumber ?? DASH} className="text-right" />
    </OverlayPanel>
  );
}
