import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";
import type { FocusLapDetail } from "../useFocusLapDetail";
import { CardTitle, ReviewCard } from "./ReviewCard";
import { SectorName } from "./ReviewMapCard";
import { CornerBars, type CornerKey } from "./SectorRangeBreakdown";

interface ReviewTiresProps {
  detail: FocusLapDetail;
  loading: boolean;
  temperature: { label: string; unit: "C" | "F" };
  selectedSector: number | null;
  cursor: { sector: number; values: Partial<Record<CornerKey, number>> | undefined } | null;
  onOpenSector: (sector: number) => void;
}

export function ReviewTires({ detail, loading, temperature, selectedSector, cursor, onOpenSector }: ReviewTiresProps) {
  const { sectorCount, ranges, metrics, metric, setMetricKey } = detail;
  const sector = selectedSector ?? 0;
  return (
    <ReviewCard label={m.review_tires_and_brakes()} className="shrink-0">
      <CardTitle aside={(
        <Button variant="app-ghost" size="app-sm" onClick={() => onOpenSector(sector)} className="shrink-0 !rounded-full bg-app-card-raised px-3 py-1 text-app-label text-app-text-secondary hover:bg-app-selected hover:text-app-text">
          {m.review_sector_details({ sector: sector + 1 })}
        </Button>
      )}>{m.review_tires_and_brakes()} <span className="text-app-detail font-normal text-app-text-muted">{metric.quantity === "temperature" ? temperature.label : metric.unit}</span></CardTitle>
      <div role="group" aria-label={m.review_tires_and_brakes()} className="mt-2 mb-3 flex flex-wrap gap-0.5">
        {metrics.map((option) => (
          <Button key={option.key} variant="app-ghost" size="app-sm" aria-pressed={option.key === metric.key} onClick={() => setMetricKey(option.key)}
            className="!rounded-full px-2.5 py-1 text-app-label text-app-text-secondary hover:text-app-text aria-pressed:bg-app-selected aria-pressed:text-app-text">
            {option.label}
          </Button>
        ))}
      </div>
      <div className="grid min-h-[142px] auto-cols-fr grid-flow-col gap-x-4">
        {ranges ? Array.from({ length: sectorCount }, (_, index) => (
          <div key={index} className={`min-w-0 transition-opacity ${selectedSector != null && selectedSector !== index ? "opacity-30" : ""}`}>
            <div className="mb-2"><SectorName index={index} /></div>
            <CornerBars ranges={ranges.sectors[index]!} domain={ranges.domain} metric={metric} cursor={cursor?.sector === index ? cursor.values : undefined} tempLabel={temperature.label} temperatureUnit={temperature.unit} />
          </div>
        )) : <p className="text-app-subtext text-app-text-muted">{loading ? m.review_loading() : m.review_no_telemetry()}</p>}
      </div>
    </ReviewCard>
  );
}
