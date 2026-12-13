import { useMemo } from "react";
import type { InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";
import {
  formatMarkerDistance,
  formatMarkerSpeed,
  inputMarkerReferenceLabel,
  projectInputMarkers,
  type MarkerKind,
  type MarkerOutcome,
  type MarkerProjection,
  type MarkerTone,
} from "@/lib/overlay-widgets/input-markers";
import { projectPit, type PitProjection } from "@/lib/overlay-widgets/pit";
import type { WidgetStatus } from "@/lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "@/lib/overlay-widgets/timing-feed";
import { m } from "@/paraglide/messages";
import { DASH, formatOverlayFixed, OverlayPanel, OverlayStat } from "../overlay-ui";
import { fuelLapsColor, PIT_LIMIT_LABEL } from "./CarWidgets";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";

type OverlayUnit = "metric" | "imperial";

const TONE_TEXT: Record<MarkerTone, string> = { good: "text-status-success", bad: "text-status-danger", neutral: "text-app-text" };
const TONE_BAR: Record<MarkerTone, string> = { good: "bg-status-success", bad: "bg-status-danger", neutral: "bg-app-accent" };

function ResultTag({ result, unit }: { result: MarkerOutcome; unit: OverlayUnit }) {
  const distance = formatMarkerDistance(Math.abs(result.deltaM), unit);
  const speed = formatMarkerSpeed(Math.abs(result.deltaSpeedMps), unit);
  return (
    <div className={`flex items-baseline gap-2 text-sm font-semibold tabular-nums ${TONE_TEXT[result.tone]}`} data-marker-tone={result.tone}>
      <span className="text-app-caption font-medium uppercase tracking-wide text-app-text-muted">{m.overlays_markers_last_result()}</span>
      <span>{result.deltaM < 0 ? m.overlays_markers_earlier({ distance }) : m.overlays_markers_later({ distance })}</span>
      <span>{result.deltaSpeedMps < 0 ? m.overlays_markers_slower({ speed }) : m.overlays_markers_faster({ speed })}</span>
    </div>
  );
}

type LiveMarkerProjection = Extract<MarkerProjection, { state: "live" }>;

function MarkerCountdown({ kind, distance, fraction }: { kind: MarkerKind; distance: string; fraction: number }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-app-caption font-semibold uppercase tracking-wide text-app-text-muted">{kind === "brake" ? m.overlays_markers_brake_in() : m.overlays_markers_throttle_in()}</span>
        <span className="text-3xl font-bold leading-none tabular-nums">{distance}</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-app-surface-alt" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
        <div className={`h-full ${TONE_BAR.neutral}`} style={{ width: `${fraction * 100}%` }} />
      </div>
    </div>
  );
}

function MarkerNextLine({ kind, distance }: { kind: MarkerKind; distance: string }) {
  return <div className="text-sm text-app-text-secondary tabular-nums">{kind === "brake" ? m.overlays_markers_next_brake({ distance }) : m.overlays_markers_next_throttle({ distance })}</div>;
}

function MarkerStats({ kind, next, unit }: { kind: MarkerKind; next: NonNullable<LiveMarkerProjection["next"]>; unit: OverlayUnit }) {
  const speedLabel = kind === "brake" ? m.overlays_markers_entry_speed() : m.overlays_markers_pickup_speed();
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-app-detail tabular-nums text-app-text-secondary">
      <span>{speedLabel} <span className="font-semibold text-app-text">{formatMarkerSpeed(next.speedMps, unit)}</span></span>
      {next.peakBrake !== undefined && <span>{m.overlays_markers_peak_brake()} <span className="font-semibold text-app-text">{Math.round(next.peakBrake * 100)}%</span></span>}
      <span>{m.overlays_markers_min_speed()} <span className="font-semibold text-app-text">{formatMarkerSpeed(next.minSpeedMps, unit)}</span></span>
    </div>
  );
}

function MarkerBody({ projection, unit }: { projection: LiveMarkerProjection; unit: OverlayUnit }) {
  const { kind, next, countdown, countdownFraction, result } = projection;
  const distance = next === undefined ? DASH : formatMarkerDistance(next.distanceM, unit);
  return (
    <>
      {countdown && next ? <MarkerCountdown kind={kind} distance={distance} fraction={countdownFraction} />
        : next === undefined ? <div className="text-sm text-app-text-secondary tabular-nums">{DASH}</div> : <MarkerNextLine kind={kind} distance={distance} />}
      {next && <MarkerStats kind={kind} next={next} unit={unit} />}
      {result && <ResultTag result={result} unit={unit} />}
    </>
  );
}

function InputMarkerWidget({ kind, unit, reference }: { kind: MarkerKind; unit: OverlayUnit; reference: InputMarkerReference }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<MarkerProjection | undefined>(
    () => feed.frame ? projectInputMarkers(feed.frame, kind, reference) : undefined,
    [feed.frame, kind, reference],
  );
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection?.state ?? "waiting";
  const title = kind === "brake" ? m.overlays_streaming_widget_brakepoints_title() : m.overlays_streaming_widget_throttlepoints_title();
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} flex w-full flex-col justify-between gap-1.5 px-3 py-2`} aria-label={title}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="truncate text-app-label font-semibold uppercase tracking-wide text-app-text-secondary">{title}</h2>
            <span className="shrink-0 rounded border border-app-border px-1.5 text-app-caption font-medium text-app-text-muted">{inputMarkerReferenceLabel(reference)}</span>
          </div>
          <MarkerBody projection={projection} unit={unit} />
        </section>
      )}
    </TimingWidgetFrame>
  );
}

export function BrakePointsWidget({ unit, reference }: { unit: OverlayUnit; reference: InputMarkerReference }) {
  return <InputMarkerWidget kind="brake" unit={unit} reference={reference} />;
}

export function ThrottlePointsWidget({ unit, reference }: { unit: OverlayUnit; reference: InputMarkerReference }) {
  return <InputMarkerWidget kind="throttle" unit={unit} reference={reference} />;
}

function PitReadout({ pit }: { pit: Extract<PitProjection, { state: "live" }> }) {
  const laps = m.streaming_laps_unit();
  return (
    <div className="grid h-full grid-cols-2 content-center gap-x-4 gap-y-3 p-3">
      {pit.pitInLaps !== undefined && <OverlayStat label={m.streaming_pit_in()} value={formatOverlayFixed(pit.pitInLaps, 1)} unit={laps} color={fuelLapsColor(pit.pitInLaps)} valueClassName="text-app-heading" />}
      {pit.pitLap !== undefined && <OverlayStat label={m.overlays_pit_lap()} value={pit.pitLap} valueClassName="text-app-heading" />}
      {pit.fuelLaps !== undefined && <OverlayStat label={m.overlays_pit_fuel_laps()} value={formatOverlayFixed(pit.fuelLaps, 1)} unit={laps} color={fuelLapsColor(pit.fuelLaps)} valueClassName="text-app-heading" />}
      {pit.tireLaps !== undefined && <OverlayStat label={m.overlays_pit_tire_laps()} value={formatOverlayFixed(pit.tireLaps, 1)} unit={laps} color={fuelLapsColor(pit.tireLaps)} valueClassName="text-app-heading" />}
    </div>
  );
}

export function PitWidget({ unit }: { unit: OverlayUnit }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<PitProjection | undefined>(
    () => feed.frame ? projectPit(feed.frame, feed.view) : undefined,
    [feed.frame, feed.view],
  );
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection?.state ?? "waiting";
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <OverlayPanel title={m.overlays_streaming_widget_pit_title()} meta={projection.limitedBy && PIT_LIMIT_LABEL[projection.limitedBy]()}>
          <PitReadout pit={projection} />
        </OverlayPanel>
      )}
    </TimingWidgetFrame>
  );
}
