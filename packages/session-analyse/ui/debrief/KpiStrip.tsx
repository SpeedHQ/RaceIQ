import type { SessionRecap } from "@raceiq/shared/racing/sessions/types";
import type { SessionAnalyseMessages } from "../../contracts/messages";
import { useSessionAnalyseHost } from "../host";

const STUDIO_CAR_IMAGE_CLASS = "object-cover object-[50%_52%] [mask-image:linear-gradient(to_right,transparent,black_35%),linear-gradient(to_bottom,black_75%,transparent)] [mask-composite:intersect]";

function weatherText(m: SessionAnalyseMessages, weather: SessionRecap["weather"]): string[] {
  const { kind, rainPercent } = weather ?? {};
  const conditions = [m.f1live_weather_clear, m.f1live_weather_light_cloud, m.f1live_weather_overcast, m.f1live_weather_light_rain, m.f1live_weather_heavy_rain, m.f1live_weather_storm];
  return [kind == null ? undefined : conditions[kind]?.(), rainPercent ? `${m.f1weather_rain_label()} ${rainPercent}%` : undefined].filter((text) => text != null);
}

function personalBestText(m: SessionAnalyseMessages, recap: SessionRecap): string | null {
  const { personalBest, bestLapSec } = recap;
  if (!personalBest || bestLapSec == null) return null;
  if (personalBest.previousBestSec == null) return m.review_debrief_pb_first();
  const time = Math.abs(personalBest.previousBestSec - bestLapSec).toFixed(3);
  return personalBest.isNew ? m.review_debrief_pb_faster({ time }) : m.review_debrief_pb_gap({ time });
}

function formatMinutes(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function KpiStrip({ recap }: { recap: SessionRecap }) {
  const { m, formatLapTime, useCarImage } = useSessionAnalyseHost();
  const carImage = useCarImage(recap.gameId, recap.carId);
  const personalBest = personalBestText(m, recap);
  const weather = weatherText(m, recap.weather);
  const { theoretical, consistency } = recap;
  const facts = [
    { label: m.recap_theoretical_best(), value: theoretical ? formatLapTime(theoretical.sumSec) : "—", sub: theoretical ? `${theoretical.deltaToBestSec.toFixed(3)} s ${m.recap_left_on_table()}` : null },
    { label: m.recap_consistency(), value: consistency ? `±${consistency.stdDevSec.toFixed(2)} s` : "—", sub: consistency ? `${consistency.rating}/5` : m.review_debrief_consistency_needs_laps() },
    { label: m.recap_laps(), value: `${recap.lapsValid}/${recap.lapsTotal}`, sub: null },
    { label: m.recap_time_on_track(), value: formatMinutes(recap.timeOnTrackSec), sub: weather.length > 0 ? weather.join(" · ") : null },
  ];
  return (
    <section aria-label={m.recap_best_lap()}>
      <h1 className="sr-only">{recap.trackName}</h1>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-app-border bg-app-border @2xl/workspace:grid-cols-4 @4xl/workspace:grid-cols-[minmax(0,2fr)_repeat(2,minmax(0,1fr))]">
        <div className="relative col-span-2 flex min-h-36 min-w-0 items-center overflow-hidden bg-app-bg px-4 py-3 @2xl/workspace:col-span-4 @2xl/workspace:min-h-44 @4xl/workspace:col-span-1 @4xl/workspace:row-span-2">
          <div className="relative z-10 min-w-0">
            <div className="text-app-compact text-app-text-muted">{m.recap_best_lap()}</div>
            <div data-testid="debrief-best-lap" className="font-mono text-app-visualization-emphasis font-semibold leading-tight tabular-nums text-app-text">{recap.bestLapSec == null ? "—" : formatLapTime(recap.bestLapSec)}</div>
            {personalBest && <div className={`text-app-compact ${recap.personalBest?.isNew ? "text-status-success" : "text-app-text-muted"}`}>{personalBest}</div>}
          </div>
          {carImage && (
            <img
              key={carImage.url}
              src={carImage.url}
              alt=""
              aria-hidden="true"
              onError={(event) => { event.currentTarget.style.display = "none"; }}
              className={`pointer-events-none absolute inset-y-0 right-0 h-full w-2/3 ${carImage.studio ? STUDIO_CAR_IMAGE_CLASS : "object-contain object-right [mask-image:linear-gradient(to_right,transparent,black_35%)]"}`}
            />
          )}
        </div>
        <dl className="contents">
          {facts.map((fact) => (
            <div key={fact.label} className="flex min-w-0 flex-col justify-center bg-app-bg px-4 py-2">
              <dt className="text-app-compact text-app-text-muted">{fact.label}</dt>
              <dd className="font-mono text-app-title font-semibold tabular-nums text-app-text">{fact.value}</dd>
              {fact.sub && <dd className="text-app-compact text-app-text-muted">{fact.sub}</dd>}
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
