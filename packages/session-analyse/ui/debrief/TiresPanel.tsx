import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import type { CornerKey } from "../review/SectorRangeBreakdown";
import type { FocusLapDetail } from "../useFocusLapDetail";
import { PANEL_CLASS, PanelHeader } from "./shared";
import { CornerBars } from "../review/SectorRangeBreakdown";
import { m } from "@raceiq/client-platform/messages";
import { Button } from "@raceiq/client-ui/button";

interface TiresPanelProps {
  detail: FocusLapDetail;
  loading: boolean;
  temperature: { label: string; unit: "C" | "F" };
  cursorSector: number | undefined;
  cursor: Partial<Record<CornerKey, number>> | undefined;
}

export function TiresPanel({ detail: { sectorCount, ranges, metrics, metric, metricKey, setMetricKey }, loading, temperature, cursorSector, cursor }: TiresPanelProps) {
  return (
    <section aria-label={m.label_tires()} data-testid="debrief-tires" className={PANEL_CLASS}>
      <PanelHeader title={m.label_tires()}>
        <div className="flex flex-wrap justify-end gap-1">
          {metrics.map((option) => (
            <Button key={option.key} variant="app-ghost" size="app-sm" aria-pressed={option.key === metricKey} onClick={() => setMetricKey(option.key)} className={`!text-app-compact ${option.key === metricKey ? "bg-app-accent/10 text-app-accent" : "text-app-text-muted"}`}>
              {option.label}
            </Button>
          ))}
        </div>
      </PanelHeader>
      {ranges ? (
        <div className="grid flex-1 auto-cols-fr grid-flow-col divide-x divide-app-border">
          {Array.from({ length: sectorCount }, (_, i) => (
            <div key={i} className="min-w-0 px-2 py-2">
              <div className="mb-2 flex items-center gap-1.5">
                <span aria-hidden="true" className="h-1 w-4 rounded" style={{ background: SECTOR_COLOR_VARS[i % SECTOR_COLOR_VARS.length] }} />
                <span className="text-app-compact font-semibold text-app-text-muted">S{i + 1}</span>
              </div>
              <CornerBars ranges={ranges.sectors[i]!} domain={ranges.domain} metric={metric} cursor={cursorSector === i ? cursor : undefined} tempLabel={temperature.label} temperatureUnit={temperature.unit} />
            </div>
          ))}
        </div>
      ) : (
        <p className="px-3 py-2 text-app-subtext text-app-text-muted">{loading ? m.review_loading() : m.review_no_telemetry()}</p>
      )}
    </section>
  );
}
