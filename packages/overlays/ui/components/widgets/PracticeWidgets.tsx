import { useEffect, useMemo, useState } from "react";
import { PitFuelGauge, PitTireGauges } from "@raceiq/race-strategy/ui";
import type { InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";
import {
  formatMarkerDistance,
  formatMarkerSpeed,
  formatSegmentDelta,
  formatSegmentTime,
  formatSignedMarkerDistance,
  inputMarkerReferenceLabel,
  projectInputMarkers,
  type MarkerKind,
  type MarkerOutcome,
  type MarkerProjection,
  type MarkerTone,
  type SegmentOutcome,
} from "../../lib/overlay-widgets/input-markers";
import { BrakeCountdownCues } from "../../lib/overlay-widgets/brake-countdown-audio";
import { projectPit, type PitProjection } from "../../lib/overlay-widgets/pit";
import type { WidgetStatus } from "../../lib/overlay-widgets/timing-common";
import { useWidgetFeed } from "../../lib/overlay-widgets/timing-feed";
import { DASH, formatOverlayFixed, OverlayPanel, OverlayStat } from "../overlay-ui";
import { fuelLapsColor, PIT_LIMIT_LABEL } from "./CarWidgets";
import { TIMING_PANEL, TimingWidgetFrame } from "./TimingWidgetFrame";
import { playCountdownTone } from "@raceiq/client-platform/media/sound";
import { m } from "@raceiq/client-platform/messages";

type OverlayUnit = "metric" | "imperial";

const TONE_TEXT: Record<MarkerTone, string> = { good: "text-status-success", bad: "text-status-danger", neutral: "text-app-text" };
const TONE_BAR: Record<MarkerTone, string> = { good: "bg-status-success", bad: "bg-status-danger", neutral: "bg-app-accent" };

function ResultTag({ result, unit }: { result: MarkerOutcome; unit: OverlayUnit }) {
  const distance = formatMarkerDistance(Math.abs(result.deltaM), unit);
  return (
    <div className="flex items-baseline gap-2 text-base font-semibold tabular-nums text-app-text">
      <span className="text-xs font-medium uppercase tracking-wide text-app-text-muted">{m.overlays_markers_last_result()}</span>
      <span>{result.deltaM < 0 ? m.overlays_markers_earlier({ distance }) : m.overlays_markers_later({ distance })}</span>
    </div>
  );
}

function SegmentTag({ segment, unit }: { segment: SegmentOutcome; unit: OverlayUnit }) {
  const { brakeDeltaM, brakeDistanceM, deltaBrakeDistanceM } = segment;
  return (
    <div className="flex flex-col gap-0.5 text-sm font-semibold tabular-nums" data-segment-tone={segment.tone}>
      <div className="flex items-baseline gap-2">
        <span className="text-xs font-medium uppercase tracking-wide text-app-text-muted">{segment.label}</span>
        <span className="text-xs font-medium text-app-text-muted">{m.overlays_markers_segment_time()}</span>
        <span className="text-app-text">{formatSegmentTime(segment.timeS)}</span>
        <span className={TONE_TEXT[segment.tone]}>{formatSegmentDelta(segment.deltaTimeS)}</span>
      </div>
      {brakeDeltaM !== null && brakeDistanceM !== null && deltaBrakeDistanceM !== null && (
        <div className="flex items-baseline gap-2 text-app-text">
          <span>{brakeDeltaM < 0
            ? m.overlays_markers_earlier({ distance: formatMarkerDistance(Math.abs(brakeDeltaM), unit) })
            : m.overlays_markers_later({ distance: formatMarkerDistance(Math.abs(brakeDeltaM), unit) })}</span>
          <span className="text-xs font-medium text-app-text-muted">{m.overlays_markers_brake_distance()}</span>
          <span>{formatMarkerDistance(brakeDistanceM, unit)}</span>
          <span>{formatSignedMarkerDistance(deltaBrakeDistanceM, unit)}</span>
        </div>
      )}
    </div>
  );
}

type LiveMarkerProjection = Extract<MarkerProjection, { state: "live" }>;

function MarkerCountdown({ kind, distance, fraction }: { kind: MarkerKind; distance: string; fraction: number }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-semibold uppercase tracking-wide text-app-text-muted">{kind === "brake" ? m.overlays_markers_brake_in() : m.overlays_markers_throttle_in()}</span>
        <span className="text-3xl font-bold leading-none tabular-nums">{distance}</span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-app-surface-alt" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
        <div className={`h-full ${TONE_BAR.neutral}`} style={{ width: `${fraction * 100}%` }} />
      </div>
    </div>
  );
}

function MarkerNextLine({ kind, distance }: { kind: MarkerKind; distance: string }) {
  return <div className="text-base text-app-text-secondary tabular-nums">{kind === "brake" ? m.overlays_markers_next_brake({ distance }) : m.overlays_markers_next_throttle({ distance })}</div>;
}

function MarkerStats({ kind, next, unit }: { kind: MarkerKind; next: NonNullable<LiveMarkerProjection["next"]>; unit: OverlayUnit }) {
  const speedLabel = kind === "brake" ? m.overlays_markers_entry_speed() : m.overlays_markers_pickup_speed();
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm tabular-nums text-app-text-secondary">
      <span>{speedLabel} <span className="font-semibold text-app-text">{formatMarkerSpeed(next.speedMps, unit)}</span></span>
      {next.peakBrake !== undefined && <span>{m.overlays_markers_peak_brake()} <span className="font-semibold text-app-text">{Math.round(next.peakBrake * 100)}%</span></span>}
      <span>{m.overlays_markers_min_speed()} <span className="font-semibold text-app-text">{formatMarkerSpeed(next.minSpeedMps, unit)}</span></span>
    </div>
  );
}

function MarkerBody({ projection, unit }: { projection: LiveMarkerProjection; unit: OverlayUnit }) {
  const { kind, next, countdown, countdownFraction, result, segment } = projection;
  const distance = next === undefined ? DASH : formatMarkerDistance(next.distanceM, unit);
  return (
    <>
      {countdown && next ? <MarkerCountdown kind={kind} distance={distance} fraction={countdownFraction} />
        : next === undefined ? <div className="text-base text-app-text-secondary tabular-nums">{DASH}</div> : <MarkerNextLine kind={kind} distance={distance} />}
      {next && <MarkerStats kind={kind} next={next} unit={unit} />}
      {segment ? <SegmentTag segment={segment} unit={unit} /> : result && <ResultTag result={result} unit={unit} />}
    </>
  );
}

const BOOP = { frequencyHz: 440, durationS: 0.12 };
const BLEEP = { frequencyHz: 1320, durationS: 0.35 };

function useBrakeCountdownAudio(enabled: boolean, next: { markerLapDistanceM: number; distanceM: number } | undefined, speedMps: number | undefined): void {
  const [cues] = useState(() => new BrakeCountdownCues());
  useEffect(() => {
    if (!enabled || !next || speedMps === undefined) {
      cues.reset();
      return;
    }
    const cue = cues.update(next.markerLapDistanceM, next.distanceM, speedMps);
    if (!cue) return;
    const tone = cue === "bleep" ? BLEEP : BOOP;
    playCountdownTone(tone.frequencyHz, tone.durationS);
  }, [cues, enabled, next, speedMps]);
}

function InputMarkerWidget({ kind, unit, reference, pinnedLapId, audibleCountdown = false }: { kind: MarkerKind; unit: OverlayUnit; reference: InputMarkerReference; pinnedLapId?: number; audibleCountdown?: boolean }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<MarkerProjection | undefined>(
    () => feed.frame ? projectInputMarkers(feed.frame, kind, reference, pinnedLapId) : undefined,
    [feed.frame, kind, reference, pinnedLapId],
  );
  useBrakeCountdownAudio(audibleCountdown && feed.status === "live", projection?.state === "live" ? projection.next : undefined, feed.view?.motion.speedMps);
  const status: WidgetStatus = feed.status !== "live" ? feed.status : projection?.state ?? "waiting";
  const title = kind === "brake" ? m.overlays_streaming_widget_brakepoints_title() : m.overlays_streaming_widget_throttlepoints_title();
  return (
    <TimingWidgetFrame status={status}>
      {projection?.state === "live" && (
        <section className={`${TIMING_PANEL} flex w-full flex-col justify-between gap-1.5 px-3 py-2`} aria-label={title}>
          <div className="flex items-center justify-between gap-2">
            <h2 className="truncate text-sm font-semibold uppercase tracking-wide text-app-text-secondary">{title}</h2>
            <span className="shrink-0 border border-app-border px-1.5 text-xs font-medium text-app-text-muted">{inputMarkerReferenceLabel(reference)}</span>
          </div>
          <MarkerBody projection={projection} unit={unit} />
        </section>
      )}
    </TimingWidgetFrame>
  );
}

export function BrakePointsWidget({ unit, reference, audibleCountdown }: { unit: OverlayUnit; reference: InputMarkerReference; audibleCountdown: boolean }) {
  return <InputMarkerWidget kind="brake" unit={unit} reference={reference} audibleCountdown={audibleCountdown} />;
}

export function ThrottlePointsWidget({ unit, reference }: { unit: OverlayUnit; reference: InputMarkerReference }) {
  return <InputMarkerWidget kind="throttle" unit={unit} reference={reference} />;
}

export function PracticeReferenceMarkers({ unit, reference, pinnedLapId }: {
  unit: OverlayUnit;
  reference: InputMarkerReference;
  pinnedLapId?: number;
}) {
  return <div className="grid gap-2 sm:grid-cols-2">
    <InputMarkerWidget kind="brake" unit={unit} reference={reference} pinnedLapId={pinnedLapId} />
    <InputMarkerWidget kind="throttle" unit={unit} reference={reference} pinnedLapId={pinnedLapId} />
  </div>;
}

function PitLapsStat({ label, value }: { label: string; value: number | undefined }) {
  return value === undefined
    ? <OverlayStat label={label} value={DASH} color="var(--app-text-muted)" valueClassName="text-app-heading" />
    : <OverlayStat label={label} value={formatOverlayFixed(value, 1)} unit={m.streaming_laps_unit()} color={fuelLapsColor(value)} valueClassName="text-app-heading" />;
}

function PitStats({ pit }: { pit: Extract<PitProjection, { state: "live" }> | undefined }) {
  return (
    <div className="grid grid-cols-4 gap-x-4">
      <PitLapsStat label={m.streaming_pit_in()} value={pit?.pitInLaps} />
      <OverlayStat label={m.overlays_pit_lap()} value={pit?.pitLap ?? DASH} color={pit?.pitLap === undefined ? "var(--app-text-muted)" : undefined} valueClassName="text-app-heading" />
      <PitLapsStat label={m.overlays_pit_fuel_laps()} value={pit?.fuelLaps} />
      <PitLapsStat label={m.overlays_pit_tire_laps()} value={pit?.tireLaps} />
    </div>
  );
}

export function PitWidget({ unit }: { unit: OverlayUnit }) {
  const feed = useWidgetFeed(unit);
  const projection = useMemo<PitProjection | undefined>(
    () => feed.frame ? projectPit(feed.frame, feed.view) : undefined,
    [feed.frame, feed.view],
  );
  const live = projection?.state === "live" ? projection : undefined;
  return (
    <TimingWidgetFrame status={feed.status}>
      <OverlayPanel title={m.overlays_streaming_widget_pit_title()} meta={live?.limitedBy ? PIT_LIMIT_LABEL[live.limitedBy]() : undefined} bodyClassName="flex flex-col justify-between gap-3 p-3">
        <PitStats pit={live} />
        {!live && <p role="status" className="text-app-caption text-app-text-muted">{m.overlays_pit_waiting_hint()}</p>}
      </OverlayPanel>
    </TimingWidgetFrame>
  );
}

export function FuelGaugeWidget({ unit }: { unit: OverlayUnit }) {
  const feed = useWidgetFeed(unit);
  return (
    <TimingWidgetFrame status={feed.status}>
      <OverlayPanel title={m.overlays_streaming_widget_fuelgauge_title()} bodyClassName="flex items-center justify-center p-3">
        {feed.view && <PitFuelGauge gameId={feed.view.simulator} view={feed.view} />}
      </OverlayPanel>
    </TimingWidgetFrame>
  );
}

export function TireGaugesWidget({ unit }: { unit: OverlayUnit }) {
  const feed = useWidgetFeed(unit);
  return (
    <TimingWidgetFrame status={feed.status}>
      <OverlayPanel title={m.overlays_streaming_widget_tiregauges_title()} bodyClassName="flex items-center p-3">
        {feed.view && <PitTireGauges gameId={feed.view.simulator} view={feed.view} pit={feed.frame?.context.pit ?? null} />}
      </OverlayPanel>
    </TimingWidgetFrame>
  );
}
