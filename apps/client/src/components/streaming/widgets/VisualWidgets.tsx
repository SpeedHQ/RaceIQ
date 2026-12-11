import { useEffect, useState } from "react";
import { convertTemp } from "@raceiq/frontend-pure/temperature";
import type { OverlayConfig } from "@/lib/streaming-config";
import type { OverlayData } from "@/lib/streaming-data";
import { m } from "@/paraglide/messages";
import { useTelemetryStore } from "@/stores/telemetry";
import { LiveTrackMap } from "../../live-track/LiveTrackMap";
import { LapTimeChart } from "../../LapTimeChart";
import { WeatherIcon } from "../../analyse/WeatherWidget";
import { DASH, OverlayLabel, OverlayMeter, OverlayNotice, OverlayPanel, OverlayStat } from "../overlay-ui";

export function TrackMapWidget({ data }: { data: OverlayData }) {
  const view = useTelemetryStore((state) => state.telemetryView);
  const meta = data.racePosition === undefined ? undefined : `P${data.racePosition}`;
  return (
    <OverlayPanel title={m.streaming_trackmap_title()} meta={meta} bodyClassName="p-2">
      {view && data.status === "live" ? <LiveTrackMap view={view} embedded /> : <OverlayNotice>{m.streaming_waiting()}</OverlayNotice>}
    </OverlayPanel>
  );
}

export function PaceWidget() {
  const sessionLaps = useTelemetryStore((state) => state.sessionLaps);
  return (
    <OverlayPanel bodyClassName="p-0">
      <LapTimeChart sessionLaps={sessionLaps} />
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
    <OverlayPanel title={m.streaming_gforce_title()} meta={total === undefined ? undefined : `${total.toFixed(2)} G`} bodyClassName="flex flex-col items-center gap-2 p-3">
      <svg viewBox="0 0 200 200" className="h-[200px] w-[200px]" role="img" aria-label={m.streaming_gforce_title()}>
        {[1, 2, 3].map((ring) => <circle key={ring} cx={G_PLOT.center} cy={G_PLOT.center} r={(G_PLOT.radius / G_RANGE) * ring} fill="none" stroke="var(--app-border)" strokeDasharray={ring === G_RANGE ? undefined : "3 4"} />)}
        <line x1={G_PLOT.center - G_PLOT.radius} x2={G_PLOT.center + G_PLOT.radius} y1={G_PLOT.center} y2={G_PLOT.center} stroke="var(--app-border)" />
        <line y1={G_PLOT.center - G_PLOT.radius} y2={G_PLOT.center + G_PLOT.radius} x1={G_PLOT.center} x2={G_PLOT.center} stroke="var(--app-border)" />
        {[1, 2].map((ring) => <text key={ring} x={G_PLOT.center + 3} y={G_PLOT.center - (G_PLOT.radius / G_RANGE) * ring - 3} fill="var(--app-text-muted)" fontSize="9" fontFamily="var(--font-mono)">{ring}G</text>)}
        {trailPath && <path d={trailPath} fill="none" stroke="var(--app-accent)" strokeOpacity=".45" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
        {current && <circle cx={current.x} cy={current.y} r="7" fill="var(--app-accent)" stroke="var(--app-bg)" strokeWidth="2" />}
      </svg>
      <div className="grid w-full grid-cols-2 gap-3 border-t border-app-border pt-2">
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
    <OverlayPanel title={m.streaming_weather_title()} meta={condition && <><WeatherIcon weather={weather.f1Kind} />{condition}</>} bodyClassName="flex flex-col justify-between gap-3 p-3">
      <div className="grid grid-cols-2 gap-4">
        <OverlayStat label={m.streaming_air_temp()} value={temp(weather.airTempC)} unit={`°${tempUnit}`} color="var(--metric-air-temperature)" valueClassName="text-app-visualization-emphasis" />
        <OverlayStat label={m.streaming_track_temp()} value={temp(weather.trackTempC)} unit={`°${tempUnit}`} color="var(--metric-track-temperature)" valueClassName="text-app-visualization-emphasis" />
      </div>
      <div className="border-t border-app-border pt-3">
        <div className="mb-1.5 flex items-baseline justify-between">
          <OverlayLabel>{m.streaming_rain()}</OverlayLabel>
          <span className="font-mono text-app-detail font-bold tabular-nums" style={{ color: "var(--metric-rain)" }}>{weather.rainPct === undefined ? DASH : `${Math.round(weather.rainPct)}%`}</span>
        </div>
        <OverlayMeter label={m.streaming_rain()} value={weather.rainPct} color="var(--metric-rain)" className="h-2" />
      </div>
    </OverlayPanel>
  );
}

