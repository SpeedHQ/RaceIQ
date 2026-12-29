import type { SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { useCarImage } from "../useCarImage";
import { CARD_CLASS } from "./shared";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";
import { DotNumber } from "@raceiq/client-ui/dot-number";

const STUDIO_CAR_IMAGE_CLASS = "object-cover object-[50%_52%] [mask-image:linear-gradient(to_right,transparent,black_35%),linear-gradient(to_bottom,black_75%,transparent)] [mask-composite:intersect]";

function weatherText(weather: SessionRecap["weather"]): string[] {
  const { kind, rainPercent } = weather ?? {};
  const conditions = [m.f1live_weather_clear, m.f1live_weather_light_cloud, m.f1live_weather_overcast, m.f1live_weather_light_rain, m.f1live_weather_heavy_rain, m.f1live_weather_storm];
  return [kind == null ? undefined : conditions[kind]?.(), rainPercent ? `${m.f1weather_rain_label()} ${rainPercent}%` : undefined].filter((text) => text != null);
}

function personalBestText(recap: SessionRecap): string | null {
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
  const carImage = useCarImage(recap.gameId, recap.carId);
  const personalBest = personalBestText(recap);
  const weather = weatherText(recap.weather);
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
      <div className="grid grid-cols-2 gap-3.5 @2xl/workspace:grid-cols-4 @4xl/workspace:grid-cols-2">
        <div className={`${CARD_CLASS} relative col-span-full flex min-h-48 items-end overflow-hidden p-4.5 @4xl/workspace:min-h-57.5 @4xl/workspace:px-7 @4xl/workspace:pb-6`}>
          <div className="relative z-10 min-w-0">
            <div className="text-app-detail text-app-text-muted">{m.recap_best_lap()}</div>
            <div data-testid="debrief-best-lap" className="my-2 text-[2rem] leading-none text-app-text @4xl/workspace:text-[2.875rem]"><DotNumber value={recap.bestLapSec == null ? "—" : formatLapTime(recap.bestLapSec)} /></div>
            {personalBest && <div className={`text-app-detail ${recap.personalBest?.isNew ? "text-status-success" : "text-app-text-muted"}`}>{personalBest}</div>}
          </div>
          {carImage && (
            <img
              key={carImage.url}
              src={carImage.url}
              alt=""
              aria-hidden="true"
              onError={(event) => { event.currentTarget.style.display = "none"; }}
              className={`pointer-events-none absolute top-0 right-0 h-24 w-7/10 @4xl/workspace:h-32.5 @4xl/workspace:w-31/50 ${carImage.studio ? STUDIO_CAR_IMAGE_CLASS : "object-contain object-right [mask-image:linear-gradient(to_right,transparent,black_35%)]"}`}
            />
          )}
        </div>
        <dl className="contents">
          {facts.map((fact) => (
            <div key={fact.label} className={`${CARD_CLASS} p-4.5 @4xl/workspace:px-5.5 @4xl/workspace:py-5`}>
              <dt className="text-app-detail text-app-text-muted">{fact.label}</dt>
              <dd className="my-2 text-2xl leading-none text-app-text"><DotNumber value={fact.value} /></dd>
              {fact.sub && <dd className="text-app-detail text-app-text-muted">{fact.sub}</dd>}
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
