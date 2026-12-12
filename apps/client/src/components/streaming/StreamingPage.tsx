import { useMemo, useState } from "react";
import { Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { m } from "@/paraglide/messages";
import { useSettings } from "@/hooks/settings";
import { buildOverlayUrl, OVERLAY_WIDGET_SIZES, OVERLAY_WIDGETS, type OverlayConfig, type OverlayWidget } from "@/lib/streaming-config";
import { useOverlayData } from "@/hooks/useOverlayData";
import { StreamOverlay } from "./StreamOverlay";
import type { OverlayData } from "@/lib/streaming-data";
import type { RecapSample } from "./widgets/RecapWidget";

const SAMPLE_STANDINGS: OverlayData["standings"] = [
  { sourceIndex: 0, position: 1, name: "A. Driver", gapToLeaderS: 0, isPlayer: false },
  { sourceIndex: 1, position: 2, name: "B. Racer", gapToLeaderS: 1.284, isPlayer: false },
  { sourceIndex: 2, position: 3, name: "You", gapToLeaderS: 2.617, isPlayer: true },
  { sourceIndex: 3, position: 4, name: "D. Speed", gapToLeaderS: 4.103, isPlayer: false },
  { sourceIndex: 4, position: 5, name: "E. Apex", gapToLeaderS: 5.776, isPlayer: false },
];

const SAMPLE_RECAP_LAP_TIMES = [98.742, 97.315, 96.904, 96.488, 101.902, 96.231, 96.105, 95.977, 96.312, 95.844, 96.02, 96.158];

const SAMPLE_RECAP: RecapSample = {
  session: { finishingPosition: 3 },
  recap: {
    sessionId: 0,
    gameId: "fm-2023",
    carName: "2023 Cadillac V-Series.R",
    trackName: "Hakone Club",
    carId: "sample",
    trackId: "sample",
    createdAt: "2026-01-01T00:00:00.000Z",
    lapsValid: 11,
    lapsTotal: 12,
    bestLapSec: 95.844,
    bestLapId: 10,
    timeOnTrackSec: 1062.096,
    distanceM: 11_880,
    sparkline: SAMPLE_RECAP_LAP_TIMES.map((lapTimeSec, index) => ({ lapId: index + 1, lapNumber: index + 1, lapTimeSec, isValid: index !== 4 })),
    theoretical: { bestSectorTimes: [31.781, 32.044, 31.812], sumSec: 95.637, deltaToBestSec: 0.207 },
    sectorStarts: [0, 1 / 3, 2 / 3],
    improvementSec: 2.898,
    consistency: { stdDevSec: 0.642, rating: 4 },
    personalBest: { isNew: true, previousBestSec: 96.201 },
    sectors: [
      { index: 1, bestLapSec: 31.9, sessionBestSec: 31.781, allTimeBestSec: 31.84, status: "record" },
      { index: 2, bestLapSec: 32.044, sessionBestSec: 32.044, allTimeBestSec: 31.98, status: "session-best" },
      { index: 3, bestLapSec: 31.9, sessionBestSec: 31.812, allTimeBestSec: 31.75, status: "lost" },
    ],
  },
};

function sampleOverlayData(unit: OverlayConfig["unit"]): OverlayData {
  return {
    status: "live",
    speed: unit === "metric" ? 234 : 145,
    speedUnit: unit === "metric" ? "km/h" : "mph",
    gear: "4",
    rpm: 8420,
    rpmFraction: 0.84,
    throttlePct: 82,
    brakePct: 0,
    steerPct: -18,
    clutchPct: 15,
    lapNumber: 8,
    totalLaps: 20,
    currentLapS: 74.326,
    lastLapS: 92.611,
    bestLapS: 92.184,
    estimatedLapS: 91.966,
    racePosition: 3,
    deltaToBestS: -0.218,
    distanceDrivenM: 48_612,
    standings: SAMPLE_STANDINGS,
    nearby: SAMPLE_STANDINGS.slice(1, 4),
    raceDataStatus: "available",
    damage: { variant: "closed-wheel", front: 109.7, rear: 49, left: 0, right: 12.9, centre: 171.7 },
    damageDataStatus: "available",
    sectors: { count: 3, current: 2, currentTimes: [30.112, 31.004, undefined], lastTimes: [30.288, 31.102, 31.221], bestTimes: [30.112, 30.951, 31.034] },
    tires: {
      compound: "Soft",
      thresholdsC: { cold: 70, warm: 100, hot: 120 },
      wheels: {
        fl: { tempC: 92, healthPct: 88, pressurePsi: 27.6, brakeTempC: 512 },
        fr: { tempC: 104, healthPct: 81, pressurePsi: 27.9, brakeTempC: 548 },
        rl: { tempC: 86, healthPct: 93, pressurePsi: 27.1, brakeTempC: 401 },
        rr: { tempC: 95, healthPct: 90, pressurePsi: 27.3, brakeTempC: 433 },
      },
    },
    fuel: { amount: 42.6, unit: "L", fillRatio: 0.39, perLap: 2.41, lapsRemaining: 17.7, pitInLaps: 9.5, limitedBy: "tires" },
    gLat: 1.84,
    gLon: -0.42,
    weather: { airTempC: 24.5, trackTempC: 36.2, rainPct: 10, f1Kind: 1 },
    ers: { format2026: false, storePct: 64, storeJ: 2_560_000, mode: "hotlap", deployedJ: 1_180_000, harvestedJ: 940_000, drsActive: false, drsAvailable: true },
  };
}

const WIDGET_COPY: Record<OverlayWidget, { title: () => string; explain: () => string }> = {
  driving: { title: m.streaming_driving_title, explain: m.streaming_driving_description },
  inputs: { title: m.streaming_inputs_title, explain: m.streaming_inputs_description },
  steering: { title: m.streaming_steering_title, explain: m.streaming_steering_description },
  timing: { title: m.streaming_timing_title, explain: m.streaming_timing_description },
  laps: { title: m.streaming_laps_title, explain: m.streaming_laps_description },
  pace: { title: m.streaming_pace_title, explain: m.streaming_pace_description },
  sectors: { title: m.streaming_sectors_title, explain: m.streaming_sectors_description },
  standings: { title: m.streaming_standings_title, explain: m.streaming_standings_description },
  nearby: { title: m.streaming_nearby_title, explain: m.streaming_nearby_description },
  tires: { title: m.streaming_tires_title, explain: m.streaming_tires_description },
  fuel: { title: m.streaming_fuel_title, explain: m.streaming_fuel_description },
  damage: { title: m.streaming_damage_title, explain: m.streaming_damage_description },
  ers: { title: m.streaming_ers_title, explain: m.streaming_ers_description },
  trackmap: { title: m.streaming_trackmap_title, explain: m.streaming_trackmap_description },
  gforce: { title: m.streaming_gforce_title, explain: m.streaming_gforce_description },
  weather: { title: m.streaming_weather_title, explain: m.streaming_weather_description },
  distance: { title: m.streaming_distance_title, explain: m.streaming_distance_description },
  recap: { title: m.streaming_recap_title, explain: m.streaming_recap_description },
};

const WIDGETS = OVERLAY_WIDGETS.map((widget) => ({ widget, ...OVERLAY_WIDGET_SIZES[widget], ...WIDGET_COPY[widget] }));

function OverlayPreview({ config }: { config: OverlayConfig }) {
  const liveData = useOverlayData(config);
  const isSample = liveData.status !== "live" && config.widget !== "recap";
  const data = isSample ? sampleOverlayData(config.unit) : liveData;
  return <div className="relative aspect-video overflow-hidden rounded-md" style={{ backgroundColor: "transparent", backgroundImage: "linear-gradient(45deg,color-mix(in srgb,var(--app-text) 8%,transparent) 25%,transparent 25%),linear-gradient(-45deg,color-mix(in srgb,var(--app-text) 8%,transparent) 25%,transparent 25%),linear-gradient(45deg,transparent 75%,color-mix(in srgb,var(--app-text) 8%,transparent) 75%),linear-gradient(-45deg,transparent 75%,color-mix(in srgb,var(--app-text) 8%,transparent) 75%)", backgroundSize: "16px 16px", backgroundPosition: "0 0,0 8px,8px -8px,-8px 0" }}><div className="absolute inset-0 origin-top-left" style={{ transform: "scale(.55)", width: "182%", height: "182%" }}><StreamOverlay config={config} data={data} recapSample={SAMPLE_RECAP} /></div>{isSample && <span className="absolute right-2 top-2 rounded bg-app-surface/90 px-2 py-1 text-xs font-medium text-app-text">{m.streaming_sample_data()}</span>}</div>;
}

export function StreamingPage() {
  const { displaySettings } = useSettings();
  const [unit, setUnit] = useState<"metric" | "imperial">(displaySettings.unit);
  const [feedback, setFeedback] = useState<Record<string, "copied" | "manual" | undefined>>({});
  const urls = useMemo(() => Object.fromEntries(WIDGETS.map(({ widget }) => [widget, buildOverlayUrl(window.location.origin, { widget, unit })])) as Record<OverlayWidget, string>, [unit]);
  async function copyUrl(widget: OverlayWidget) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(urls[widget]);
      setFeedback((current) => ({ ...current, [widget]: "copied" }));
    } catch {
      setFeedback((current) => ({ ...current, [widget]: "manual" }));
    }
  }
  return <main className="mx-auto w-full max-w-6xl space-y-6 p-4 sm:p-6">
    <header className="flex flex-wrap items-start justify-between gap-4"><div><h1 className="text-xl font-semibold">{m.streaming_title()}</h1><p className="mt-1 max-w-3xl text-sm text-app-text-muted">{m.streaming_intro()}</p></div><label className="flex items-center gap-2 text-sm">{m.streaming_units()}<select className="rounded-md border border-app-border bg-app-surface px-3 py-2" value={unit} onChange={(event) => setUnit(event.target.value as "metric" | "imperial")}><option value="metric">{m.streaming_metric()}</option><option value="imperial">{m.streaming_imperial()}</option></select></label></header>
    <section className="rounded-lg border border-app-border bg-app-surface p-4"><h2 className="mb-2 text-sm font-semibold">{m.streaming_obs_steps_title()}</h2><ol className="list-inside list-decimal space-y-1 text-sm text-app-text-secondary"><li>{m.streaming_obs_step_one()}</li><li>{m.streaming_obs_step_two()}</li><li>{m.streaming_obs_step_three()}</li><li>{m.streaming_obs_step_four()}</li></ol><p className="mt-3 text-xs text-app-text-muted">{m.streaming_game_running_note()}</p><p className="mt-1 text-xs text-app-text-muted">{m.streaming_f1_semantics_note()}</p></section>
    <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">{WIDGETS.map(({ widget, width, height, title, explain }) => {
      const config: OverlayConfig = { widget, unit };
      return <article key={widget} className="min-w-0 rounded-lg border border-app-border bg-app-surface p-4"><div className="flex items-center gap-2"><Video className="size-4 text-app-accent"/><h2 className="font-semibold">{title()}</h2></div><p className="my-2 min-h-10 text-sm text-app-text-muted">{explain()}</p><OverlayPreview config={config}/><p className="mt-2 text-xs text-app-text-muted">{m.streaming_recommended_size({ width, height })} · {m.streaming_fps()}</p><label className="mt-3 block text-xs font-medium">{m.streaming_source_url()}<input readOnly value={urls[widget]} onFocus={(event) => event.currentTarget.select()} className="mt-1 w-full rounded-md border border-app-border bg-app-bg px-2 py-2 font-mono text-xs" aria-label={m.streaming_source_url()}/></label><div className="mt-2 flex flex-wrap gap-2"><Button variant="app-outline" size="app-sm" onClick={() => void copyUrl(widget)}>{m.streaming_copy_url()}</Button><a className="inline-flex min-h-8 items-center rounded-md border border-app-border px-3 text-xs font-medium hover:bg-app-surface-hover" href={urls[widget]} target="_blank" rel="noopener noreferrer">{m.streaming_open_preview()}</a></div>{feedback[widget] && <p className="mt-2 text-xs" role="status">{feedback[widget] === "copied" ? m.streaming_copy_success() : m.streaming_manual_copy()}</p>}</article>;
    })}</section>
  </main>;
}
