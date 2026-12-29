import { useEffect, useMemo, useState } from "react";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import type { OverlayConfig } from "../../lib/streaming-config";
import type { OverlayData } from "../../lib/streaming-data";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import { buildTrackGeometry, headingUpRotation, lapFractionMarker, proximityRadiusM, selectTrackOutline, trackMapSource } from "../../lib/overlay-widgets/track-map";
import { useOverlaySample } from "../../lib/overlay-widgets/sample";
import { DEFAULT_TRACK_MAP_ZOOM_LEVEL, type TrackMapZoom } from "../../../contracts/layout";
import { DASH, OverlayLabel, OverlayMeter, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";
import { useTrackBoundaries, useTrackOutline } from "@raceiq/client-platform/hooks/track-queries";
import { m } from "@raceiq/client-platform/messages";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { LapTimeChart } from "@raceiq/client-ui/lap-time-chart";
import { WeatherIcon } from "@raceiq/client-ui/weather-icon";
import { LiveTrackMap } from "../../live-track/LiveTrackMap";

const LAP_FRACTION_MAP_SIZE = 396;
const HEADING_LOOKAHEAD_FRACTION = 0.002;

/** Outline from the REST track data with the car placed by lap fraction, for games without a world position. */
function useLapFractionOutline(view: LiveTelemetryView) {
  const trackId = view.identity.trackId || undefined;
  const boundaries = useTrackBoundaries(trackId, view.simulator);
  const outlineQuery = useTrackOutline(trackId, view.simulator);
  const outline = useMemo(
    () => selectTrackOutline(boundaries.data as Parameters<typeof selectTrackOutline>[0], outlineQuery.data as Parameters<typeof selectTrackOutline>[1]),
    [boundaries.data, outlineQuery.data],
  );
  const geometry = useMemo(() => outline ? buildTrackGeometry(outline, LAP_FRACTION_MAP_SIZE, LAP_FRACTION_MAP_SIZE) : null, [outline]);
  const loading = !trackId || boundaries.isFetching || outlineQuery.isFetching;
  return { outline, geometry, loading };
}

function LapFractionTrackMap({ view, zoom, zoomLevel }: { view: LiveTelemetryView; zoom: TrackMapZoom; zoomLevel: number }) {
  const { outline, geometry, loading } = useLapFractionOutline(view);
  if (!outline || !geometry) return <OverlayNotice>{loading ? m.streaming_waiting() : m.streaming_unavailable_game()}</OverlayNotice>;
  const lapFraction = view.timing.lapFraction;
  const marker = lapFractionMarker(lapFraction, outline);
  const markerAt = marker ? geometry.toCanvas(marker) : null;
  const proximity = zoom === "proximity" && markerAt !== null;
  const windowSize = proximity ? proximityRadiusM(zoomLevel) * 2 * geometry.scale : LAP_FRACTION_MAP_SIZE;
  const viewBox = proximity
    ? `${markerAt.x - windowSize / 2} ${markerAt.y - windowSize / 2} ${windowSize} ${windowSize}`
    : `0 0 ${LAP_FRACTION_MAP_SIZE} ${LAP_FRACTION_MAP_SIZE}`;
  const ahead = proximity && lapFraction !== undefined ? lapFractionMarker((lapFraction + HEADING_LOOKAHEAD_FRACTION) % 1, outline) : null;
  const aheadAt = ahead ? geometry.toCanvas(ahead) : null;
  const rotationDeg = proximity && aheadAt
    ? headingUpRotation(Math.atan2(aheadAt.y - markerAt.y, aheadAt.x - markerAt.x)) * 180 / Math.PI
    : 0;
  const unit = windowSize / LAP_FRACTION_MAP_SIZE;
  return (
    <svg viewBox={viewBox} className="h-full w-full text-app-text" role="img" aria-label={m.streaming_trackmap_title()}>
      <g transform={rotationDeg && markerAt ? `rotate(${rotationDeg} ${markerAt.x} ${markerAt.y})` : undefined}>
        <path d={geometry.path} fill="none" stroke="currentColor" strokeOpacity={0.75} strokeWidth={5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
      </g>
      {markerAt && <circle cx={markerAt.x} cy={markerAt.y} r={8 * unit} fill="var(--app-accent)" stroke="var(--app-bg)" strokeWidth={2 * unit} />}
    </svg>
  );
}

export function TrackMapWidget({ data, zoom = "full", zoomLevel = DEFAULT_TRACK_MAP_ZOOM_LEVEL }: { data: OverlayData; zoom?: TrackMapZoom; zoomLevel?: number }) {
  const sample = useOverlaySample();
  const liveView = useTelemetryStore((state) => state.telemetryView);
  const liveSchema = useTelemetryStore((state) => state.telemetrySchema);
  const view = sample?.view ?? liveView;
  const schema = sample?.schema ?? liveSchema;
  const source = schema ? trackMapSource(schema) : undefined;
  const meta = data.racePosition === undefined ? undefined : `P${data.racePosition}`;
  const content = !view || !schema || data.status !== "live" ? <OverlayNotice>{m.streaming_waiting()}</OverlayNotice>
    : source === undefined ? <OverlayNotice>{m.streaming_unavailable_game()}</OverlayNotice>
      : source === "position" ? <LiveTrackMap view={view} gapTrend={sample?.frame.context.gapTrend} embedded zoom={zoom} zoomLevel={zoomLevel} /> : <LapFractionTrackMap view={view} zoom={zoom} zoomLevel={zoomLevel} />;
  if (zoom === "proximity") {
    return (
      <section aria-label={m.streaming_trackmap_title()} className="flex size-full items-center justify-center text-app-text" style={{ containerType: "size" }}>
        <div className="overflow-hidden rounded-full" style={PROXIMITY_DISC_STYLE}>{content}</div>
      </section>
    );
  }
  return (
    <OverlayPanel title={m.streaming_trackmap_title()} meta={meta} bodyClassName="px-3.5 pb-3">
      {content}
    </OverlayPanel>
  );
}

const PROXIMITY_DISC_STYLE = {
  width: "min(100cqw, 100cqh)",
  height: "min(100cqw, 100cqh)",
  background: "radial-gradient(circle closest-side, color-mix(in srgb, var(--app-bg) 75%, transparent), color-mix(in srgb, var(--app-bg) 40%, transparent) 75%, transparent)",
  maskImage: "radial-gradient(circle closest-side, black 70%, transparent)",
} as const;

export function PaceWidget() {
  const sample = useOverlaySample();
  const liveSessionLaps = useTelemetryStore((state) => state.sessionLaps);
  const sessionLaps = sample?.sessionLaps ?? liveSessionLaps;
  return (
    <OverlayPanel title={m.streaming_laps_title()} bodyClassName="px-3.5 pb-3 [&_.rounded]:rounded-none">
      <LapTimeChart sessionLaps={sessionLaps} bare />
    </OverlayPanel>
  );
}

const G_RANGE = 3;
const G_TRAIL_MS = 1_500;
const G_PLOT = { center: 100, radius: 88 };

type GSample = { lat: number; lon: number; at: number };

export function GForceWidget({ data }: { data: OverlayData }) {
  const [trail, setTrail] = useState<GSample[]>([]);
  const sequence = data.inputFrame?.sequence;
  const live = data.status === "live" && data.gLat !== undefined && data.gLon !== undefined;

  useEffect(() => {
    if (!live) {
      setTrail([]);
      return;
    }
    const now = performance.now();
    setTrail((old) => [...old.filter((sample) => now - sample.at < G_TRAIL_MS), { lat: data.gLat!, lon: data.gLon!, at: now }]);
  }, [live, sequence, data.gLat, data.gLon]);

  const point = (lat: number, lon: number) => {
    const scale = G_PLOT.radius / G_RANGE;
    const clamp = (value: number) => Math.max(-G_RANGE, Math.min(G_RANGE, value));
    return { x: G_PLOT.center + clamp(lat) * scale, y: G_PLOT.center - clamp(lon) * scale };
  };
  const current = live ? point(data.gLat!, data.gLon!) : undefined;
  const total = live ? Math.hypot(data.gLat!, data.gLon!) : undefined;
  const trailPath = trail.map((sample, index) => {
    const { x, y } = point(sample.lat, sample.lon);
    return `${index ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");

  return (
    <OverlayPanel title={m.streaming_gforce_title()} meta={total === undefined ? undefined : `${total.toFixed(2)} G`} bodyClassName="flex flex-col items-center gap-2 px-3.5 pb-3">
      <svg viewBox="0 0 200 200" className="h-[200px] w-[200px]" role="img" aria-label={m.streaming_gforce_title()}>
        {[1, 2, 3].map((ring) => <circle key={ring} cx={G_PLOT.center} cy={G_PLOT.center} r={(G_PLOT.radius / G_RANGE) * ring} fill="none" stroke="var(--app-border)" strokeDasharray={ring === G_RANGE ? undefined : "3 4"} />)}
        <line x1={G_PLOT.center - G_PLOT.radius} x2={G_PLOT.center + G_PLOT.radius} y1={G_PLOT.center} y2={G_PLOT.center} stroke="var(--app-border)" />
        <line y1={G_PLOT.center - G_PLOT.radius} y2={G_PLOT.center + G_PLOT.radius} x1={G_PLOT.center} x2={G_PLOT.center} stroke="var(--app-border)" />
        {[1, 2].map((ring) => <text key={ring} x={G_PLOT.center + 3} y={G_PLOT.center - (G_PLOT.radius / G_RANGE) * ring - 3} fill="var(--app-text-muted)" fontSize="9">{ring}G</text>)}
        {trailPath && <path d={trailPath} fill="none" stroke="var(--app-accent)" strokeOpacity=".45" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
        {current && <circle cx={current.x} cy={current.y} r="7" fill="var(--app-accent)" stroke="var(--app-bg)" strokeWidth="2" />}
      </svg>
      <div className="grid w-full grid-cols-2 gap-3">
        <OverlayStat label={m.streaming_g_lateral()} value={data.gLat === undefined ? DASH : Math.abs(data.gLat).toFixed(2)} unit="G" valueClassName="text-app-heading" />
        <OverlayStat label={m.streaming_g_longitudinal()} value={data.gLon === undefined ? DASH : data.gLon.toFixed(2)} unit="G" valueClassName="text-app-heading" className="text-right" />
      </div>
    </OverlayPanel>
  );
}

const F1_WEATHER_LABELS = [
  m.f1live_weather_clear,
  m.f1live_weather_light_cloud,
  m.f1live_weather_overcast,
  m.f1live_weather_light_rain,
  m.f1live_weather_heavy_rain,
  m.f1live_weather_storm,
] as const;

export function WeatherConditionsWidget({ data, unit }: { data: OverlayData; unit: OverlayConfig["unit"] }) {
  const weather = data.weather;
  const tempUnit = unit === "imperial" ? "F" : "C";
  const temp = (celsius: number | undefined) => celsius === undefined ? DASH : convertTemp(celsius, tempUnit, "C").toFixed(1);
  const condition = weather.f1Kind === undefined ? undefined : (F1_WEATHER_LABELS[weather.f1Kind] ?? m.f1live_weather_unknown)();
  return (
    <OverlayPanel title={m.streaming_weather_title()} meta={condition && <><WeatherIcon weather={weather.f1Kind} />{condition}</>} bodyClassName="flex flex-col justify-between gap-2 px-3.5 pb-3">
      <div className="grid grid-cols-2 gap-4">
        <OverlayStat label={m.streaming_air_temp()} value={temp(weather.airTempC)} unit={`°${tempUnit}`} color="var(--metric-air-temperature)" valueClassName="text-app-visualization-emphasis" />
        <OverlayStat label={m.streaming_track_temp()} value={temp(weather.trackTempC)} unit={`°${tempUnit}`} color="var(--metric-track-temperature)" valueClassName="text-app-visualization-emphasis" />
      </div>
      <div>
        <div className="mb-1 flex items-baseline justify-between">
          <OverlayLabel>{m.streaming_rain()}</OverlayLabel>
          <span className={`text-app-detail tabular-nums ${weather.rainPct === undefined ? "" : "font-semibold"}`} style={{ color: "var(--metric-rain)" }}>{weather.rainPct === undefined ? DASH : `${Math.round(weather.rainPct)}%`}</span>
        </div>
        <OverlayMeter label={m.streaming_rain()} value={weather.rainPct} color="var(--metric-rain)" className="h-2" />
      </div>
    </OverlayPanel>
  );
}

