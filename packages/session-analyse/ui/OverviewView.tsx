import type { SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useCallback, useMemo, useState } from "react";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import type { ReviewBaseline, ReviewExperiment } from "../contracts/ui";
import { lapNote } from "./review/lap-note";
import { mapIssueMarkers } from "./review/map-issue-markers";
import { ReviewChanges } from "./review/ReviewChanges";
import { ReviewLapList } from "./review/ReviewLapList";
import { ReviewMapCard, type SectorFigure } from "./review/ReviewMapCard";
import { type ReviewMode, ReviewResult } from "./review/ReviewResult";
import { ReviewTires } from "./review/ReviewTires";
import { type CountedLaps, countedLaps } from "./review/review-laps";
import { SectorMap } from "./review/SectorMap";
import { bandColor, CORNERS, type CornerKey, sectorIndexForTelemetryIndex, tuneMetricValue } from "./review/SectorRangeBreakdown";
import { changeBetween, changeColor, signed, type VersionFigures, versionFigures } from "./review/version-figures";
import type { FocusLapDetail } from "./useFocusLapDetail";
import type { LapReview } from "./useLapReview";

type Units = ReturnType<typeof useUnits>;

interface OverviewViewProps {
  review: LapReview;
  focusLap: LapMeta;
  detail: FocusLapDetail;
  test: ReviewExperiment | undefined;
  summary: ExperimentVersionSummary | undefined;
  baseline: ReviewBaseline | undefined;
  onSelectLap: (lapId: number) => void;
  onOpenSector: (sector: number) => void;
}

export function OverviewView({ review, focusLap, detail, test, summary, baseline, onSelectLap, onOpenSector }: OverviewViewProps) {
  const { gameId, laps, aligned } = review;
  const units = useUnits(gameId);
  const [mode, setMode] = useState<ReviewMode>("version");
  const [selectedSector, setSelectedSector] = useState<number | null>(null);
  const [markedFraction, setMarkedFraction] = useState<number | null>(null);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const counted = useMemo(() => countedLaps(laps, summary), [laps, summary]);
  const current = useMemo(() => ({ label: test?.label ?? m.review_this_version(), figures: versionFigures(counted, summary) }), [test?.label, counted, summary]);
  const base = useMemo(() => baseline && { label: baseline.label, figures: versionFigures(countedLaps(baseline.laps, baseline.summary), baseline.summary) }, [baseline]);
  const comparing = mode === "comparison" && base != null;

  return (
    <div className="relative @min-[1000px]/workspace:min-h-[36rem] @min-[1000px]/workspace:flex-1 @min-[1000px]/workspace:basis-0">
      <div data-testid="review-overview" className="grid grid-cols-1 gap-3.5 px-4 pt-3.5 pb-5 @4xl/workspace:px-7 @min-[1000px]/workspace:absolute @min-[1000px]/workspace:inset-0 @min-[1000px]/workspace:grid-cols-[minmax(0,1.05fr)_minmax(0,1.25fr)_minmax(0,1fr)] @min-[1000px]/workspace:grid-rows-[minmax(0,1fr)]">
        <div className={COLUMN_CLASS}>
          <ReviewMapCard
            {...(comparing ? comparedMap(base.figures, current.figures, baseline?.significance) : lapMap(focusLap, detail, counted))}
            selectedSector={selectedSector}
            onSelectSector={setSelectedSector}
          >
            <LapMap review={review} focusLap={focusLap} detail={detail} units={units} selectedSector={selectedSector} markedFraction={markedFraction} onHover={setHoverIndex} />
          </ReviewMapCard>
          <ReviewChanges test={test} issues={detail.issues} onMark={setMarkedFraction} />
        </div>
        <div className={COLUMN_CLASS}>
          <ReviewResult mode={mode} onModeChange={setMode} kind={test?.kind ?? "setup"} current={current} base={base ?? null} issueCount={detail.issues?.length} units={units} />
        </div>
        <div className={COLUMN_CLASS}>
          <ReviewTires detail={detail} loading={aligned.isLoading} temperature={{ label: units.tempLabel, unit: units.temperatureUnit }} selectedSector={selectedSector} cursor={hoveredCorners(hoverIndex, detail)} onOpenSector={onOpenSector} />
          <ReviewLapList laps={laps} counted={counted} selectedLapId={focusLap.id} onSelectLap={onSelectLap} />
        </div>
      </div>
    </div>
  );
}

const COLUMN_CLASS = "flex min-w-0 flex-col gap-3.5 @min-[1000px]/workspace:min-h-0";

const SIGNIFICANCE_TEXT = {
  significant: m.review_difference_significant,
  "not-significant": m.review_difference_unclear,
  inconclusive: m.review_difference_too_few,
};

/** The selected lap over the map, each sector against the best one of the counted laps. */
function lapMap(lap: LapMeta, detail: FocusLapDetail, counted: CountedLaps) {
  const name = m.analyse_lap_number({ lap: lap.lapNumber });
  const isBest = lap.id === counted.best?.id;
  const times = detail.sectorTimes?.times ?? lap.sectorTimes;
  const sectors = Array.from({ length: times?.length || detail.sectorCount }, (_, index): SectorFigure => {
    const time = times?.[index];
    if (!time || time <= 0) return { value: "—", note: "\u00a0" };
    const rivals = counted.laps.flatMap(({ sectorTimes }) => (sectorTimes?.[index] ? [sectorTimes[index]] : []));
    const gap = rivals.length > 0 ? time - Math.min(...rivals) : null;
    return { value: time.toFixed(3), note: gap == null ? "\u00a0" : gap <= 0.0005 ? m.review_best_of_these_laps() : `+${gap.toFixed(3)}` };
  });
  return {
    title: isBest || !counted.ids.has(lap.id) ? `${name}, ${lapNote(lap, counted)}` : name,
    aside: <b className="shrink-0 text-app-heading font-semibold tabular-nums text-app-text">{formatLapTime(lap.lapTime)}</b>,
    sectors,
  };
}

/** The same map with what each sector gained or lost against the version before. */
function comparedMap(before: VersionFigures, after: VersionFigures, significance: ReviewBaseline["significance"]) {
  const change = changeBetween(before.averageS, after.averageS, 2);
  const sectorCount = Math.max(before.sectorsS?.length ?? 0, after.sectorsS?.length ?? 0) || 3;
  return {
    title: change != null && change > 0 ? m.review_where_it_lost() : m.review_where_it_gained(),
    aside: significance && <span className="shrink-0 rounded-full bg-app-card-raised px-2.5 py-1 text-app-label text-app-text-secondary">{SIGNIFICANCE_TEXT[significance]()}</span>,
    sectors: Array.from({ length: sectorCount }, (_, index): SectorFigure => {
      const sectorChange = changeBetween(before.sectorsS?.[index], after.sectorsS?.[index], 2);
      return sectorChange == null ? { value: "—", note: "\u00a0" } : { value: signed(sectorChange, 2), color: changeColor(sectorChange), note: "\u00a0" };
    }),
  };
}

function LapMap({ review: { gameId, aligned }, focusLap, detail, units, selectedSector, markedFraction, onHover }: {
  review: LapReview;
  focusLap: LapMeta;
  detail: FocusLapDetail;
  units: Units;
  selectedSector: number | null;
  markedFraction: number | null;
  onHover: (index: number | null) => void;
}) {
  const issueMarkers = useMemo(() => mapIssueMarkers(detail.issues ?? []), [detail.issues]);
  const readout = useMetricReadout(detail.metric, units);
  if (detail.telemetry.length === 0) return <p className="p-4 text-center text-app-subtext text-app-text-muted">{aligned.isLoading ? m.review_loading() : m.review_no_telemetry()}</p>;
  return (
    <SectorMap
      gameId={gameId}
      telemetry={detail.telemetry}
      sectorTimes={detail.sectorTimes}
      highlight={selectedSector ?? undefined}
      showTimes={false}
      trackId={focusLap.trackId}
      issueMarkers={issueMarkers}
      markFraction={markedFraction}
      readout={readout}
      onHover={onHover}
    />
  );
}

/** The tire values at the pointed spot of the map, for the bars of its sector. */
function hoveredCorners(index: number | null, { telemetry, metric, sectorTimes, sectorCount }: FocusLapDetail) {
  const frame = index == null ? undefined : telemetry[index];
  if (index == null || !frame) return null;
  const values: Partial<Record<CornerKey, number>> = {};
  CORNERS.forEach((corner, wheel) => {
    const value = tuneMetricValue(frame, metric, wheel);
    if (value !== undefined) values[corner] = value;
  });
  return { sector: sectorTimes ? sectorIndexForTelemetryIndex(index, sectorTimes.boundaryIndices, sectorCount) : 0, values };
}

/** Hover readout for the map: the selected metric's four corner values at the cursor's point on the lap. */
function useMetricReadout(metric: FocusLapDetail["metric"], units: Units) {
  return useCallback(
    (frame: SemanticTuneSample) =>
      CORNERS.map((corner, index) => {
        const value = tuneMetricValue(frame, metric, index);
        if (value === undefined) return { label: corner, value: "—" };
        const text = metric.quantity === "temperature" ? `${units.temp(value).toFixed(1)} ${units.tempLabel}` : `${value.toFixed(metric.key === "wear" ? 0 : 1)} ${metric.unit}`;
        return { label: corner, value: text, color: metric.semantic ? bandColor(value) : metric.accent };
      }),
    [metric, units],
  );
}
