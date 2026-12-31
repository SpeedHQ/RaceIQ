import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { SessionRaceStrategy, StrategyStints } from "@raceiq/race-strategy/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { useMemo, useState } from "react";
import { FindingsPanel, PriorityList } from "./debrief/FindingsPanel";
import { KpiStrip } from "./debrief/KpiStrip";
import { PacePanel } from "./debrief/PacePanel";
import { issueKey, PANEL_CLASS, type Priority, SectionStatus } from "./debrief/shared";
import { TiresPanel } from "./debrief/TiresPanel";
import { TrackMapPanel } from "./debrief/TrackMapPanel";
import { buildTrackPath, cornerLabelsAt, insightFrames, lapFractionOfFrame, selectPriorities } from "./debrief-model";
import { useSessionReview } from "./SessionReviewLayout";
import { useFocusLapDetail } from "./useFocusLapDetail";
import type { LapReview } from "./useLapReview";
import { IRacingIncidentReport } from "./IRacingIncidentReport";
import { CORNERS, sectorIndexForTelemetryIndex, tuneMetricValue } from "./review/SectorRangeBreakdown";
import { useAlignedTelemetry } from "@raceiq/client-platform/hooks/aligned-telemetry";
import { useLapInsights } from "@raceiq/client-platform/hooks/laps";
import { useSessionRecapWithEvidence } from "@raceiq/client-platform/hooks/session-queries";
import { useTrackCorners, useTrackOutline, useTrackSectorBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";

const SECTION_CARD_CLASS = "empty:hidden [&>section]:m-0 [&>section]:rounded-app-card [&>section]:border-0 [&>section]:bg-app-card [&_h2]:text-app-heading [&_h2]:font-medium";
const SECTION_PADDING_CLASS = "[&>section]:px-4.5 [&>section]:pt-5 [&>section]:pb-6 @4xl/workspace:[&>section]:px-5.5";

export function SessionDebriefRoute() {
  const { sessionId, review, focusLap } = useSessionReview();
  const { gameId, laps, displayedLaps, aligned } = review;
  const recapQuery = useSessionRecapWithEvidence(sessionId, gameId);
  const recap = recapQuery.data;
  const bestLapId = recap?.bestLapId ?? null;
  const insightsQuery = useLapInsights(bestLapId);
  const { path, corners, sectorStarts, priorities } = useDebriefTrackData(recap, gameId, aligned.data, insightsQuery.data);
  const detail = useFocusLapDetail(review);
  const units = useUnits(gameId);
  const { activeFraction, pinnedIssue, setHoverFraction, togglePin } = useIssueFocus(detail.issues);

  const { metric } = detail;
  const { cursor, cursorSector, formatValue } = useDebriefCursor(detail, activeFraction, units);
  const showMap = path != null || recap?.sectors != null;

  return (
    <div data-testid="session-debrief" className={`grid w-full grid-cols-1 gap-x-3.5 px-4 pt-3.5 *:mb-3.5 @4xl/workspace:px-7 ${showMap ? "@4xl/workspace:grid-cols-[minmax(0,13fr)_minmax(0,12fr)] @4xl/workspace:grid-rows-[repeat(7,auto)_1fr]" : ""}`}>
      {recap ? <KpiStrip recap={recap} /> : <div className={PANEL_CLASS}><SectionStatus isError={recapQuery.isError} onRetry={() => void recapQuery.refetch()} /></div>}
      <FindingsPanel
        workOnNext={<WorkOnNext recap={recap} recapQuery={recapQuery} insightsQuery={insightsQuery} priorities={priorities} activeFraction={activeFraction} onHover={setHoverFraction} />}
        detail={detail}
        corners={corners}
        issuesLap={bestLapId != null && bestLapId !== focusLap.id ? focusLap.lapNumber : null}
        activeFraction={activeFraction}
        pinnedIssue={pinnedIssue}
        onHover={setHoverFraction}
        onTogglePin={togglePin}
      />
      {showMap && (
        <TrackMapPanel
          path={path}
          sectors={recap?.sectors ?? undefined}
          sectorStarts={sectorStarts}
          priorities={priorities}
          issues={detail.issues}
          corners={corners}
          activeFraction={activeFraction}
          onHover={setHoverFraction}
          readout={cursor && (
            <>
              <div className="text-app-text-muted">{metric.label}</div>
              {CORNERS.map((corner) => (
                <div key={corner} className="flex justify-between gap-3 font-mono tabular-nums">
                  <span>{corner}</span>
                  <span>{cursor[corner] === undefined ? "—" : formatValue(cursor[corner])}</span>
                </div>
              ))}
            </>
          )}
          className={`@4xl/workspace:sticky @4xl/workspace:top-15.5 @4xl/workspace:col-start-1 @4xl/workspace:row-span-full @4xl/workspace:self-start ${path ? "@4xl/workspace:h-[calc(100cqh-4.75rem)]" : ""}`}
        />
      )}
      <TiresPanel detail={detail} loading={aligned.isLoading} temperature={{ label: units.tempLabel, unit: units.temperatureUnit }} cursorSector={cursorSector} cursor={cursor} />
      <PacePanel laps={laps} statLaps={displayedLaps} />
      <div className={`${SECTION_CARD_CLASS} [&>section]:px-1.5 [&>section]:pt-3 [&>section]:pb-4 @4xl/workspace:[&>section]:px-2.5 [&>section>div:first-child]:border-b-0`}>
        <StrategyStints key={`stints-${gameId}:${sessionId}`} gameId={gameId} sessionId={sessionId} />
      </div>
      <div className={`${SECTION_CARD_CLASS} ${SECTION_PADDING_CLASS}`}>
        <SessionRaceStrategy key={`strategy-${gameId}:${sessionId}`} gameId={gameId} sessionId={sessionId} laps={laps} />
      </div>
      {gameId === "iracing" && (
        <div className={`${SECTION_CARD_CLASS} ${SECTION_PADDING_CLASS}`}>
          <IRacingIncidentReport sessionId={sessionId} />
        </div>
      )}
    </div>
  );
}

function WorkOnNext({ recap, recapQuery, insightsQuery, priorities, activeFraction, onHover }: {
  recap: SessionRecap | undefined;
  recapQuery: ReturnType<typeof useSessionRecapWithEvidence>;
  insightsQuery: ReturnType<typeof useLapInsights>;
  priorities: Priority[];
  activeFraction: number | null;
  onHover: (fraction: number | null) => void;
}) {
  const { sessionId, review, basePath } = useSessionReview();
  if (!recap) return <p role="status" className="py-2 text-app-subtext text-app-text-muted">{recapQuery.isError ? m.review_debrief_load_error() : m.review_loading()}</p>;
  if (recap.bestLapId == null) return <p className="py-2 text-app-subtext text-app-text-muted">{m.review_no_valid_laps()}</p>;
  if (!insightsQuery.data) return <div className="py-2"><SectionStatus isError={insightsQuery.isError} onRetry={() => void insightsQuery.refetch()} /></div>;
  return <PriorityList gameId={review.gameId} sessionId={sessionId} lapId={recap.bestLapId} priorities={priorities} analysePath={`${basePath}/track`} activeFraction={activeFraction} onHover={onHover} />;
}

function useIssueFocus(issues: ReturnType<typeof useFocusLapDetail>["issues"]) {
  const [hoverFraction, setHoverFraction] = useState<number | null>(null);
  const [pin, setPin] = useState<string | null>(null);
  const pinnedIssue = issues?.find((issue) => issueKey(issue) === pin);
  const activeFraction = hoverFraction ?? pinnedIssue?.distanceFrac ?? null;
  const togglePin = (issue: NonNullable<typeof issues>[number]) => setPin(issue === pinnedIssue ? null : issueKey(issue));
  return { activeFraction, pinnedIssue, setHoverFraction, togglePin };
}

function useDebriefCursor(detail: ReturnType<typeof useFocusLapDetail>, activeFraction: number | null, units: ReturnType<typeof useUnits>) {
  const { telemetry, sectorTimes, sectorCount, metric } = detail;
  const cursorIndex = activeFraction == null || telemetry.length === 0 ? undefined : Math.round(activeFraction * (telemetry.length - 1));
  const cursor = cursorIndex === undefined ? undefined : Object.fromEntries(CORNERS.flatMap((corner, index) => {
    const value = tuneMetricValue(telemetry[cursorIndex]!, metric, index);
    return value === undefined ? [] : [[corner, value]];
  }));
  const cursorSector = cursorIndex === undefined || !sectorTimes ? undefined : sectorIndexForTelemetryIndex(cursorIndex, sectorTimes.boundaryIndices, sectorCount);
  const formatValue = (value: number) => (metric.quantity === "temperature" ? `${units.temp(value).toFixed(1)} ${units.tempLabel}` : `${value.toFixed(metric.key === "wear" ? 0 : 1)} ${metric.unit}`);
  return { cursor, cursorSector, formatValue };
}

function useDebriefTrackData(recap: SessionRecap | undefined, gameId: GameId, alignedSet: LapReview["aligned"]["data"], insights: LapInsight[] | undefined) {
  const bestLapId = recap?.bestLapId ?? null;
  // Priorities describe the best lap, which the driver may have left out of the lap selection.
  const missingBestLap = alignedSet != null && bestLapId != null && !alignedSet.laps.some((lap) => lap.lapId === bestLapId);
  const bestLapIds = useMemo(() => (missingBestLap && bestLapId != null ? [bestLapId] : []), [missingBestLap, bestLapId]);
  const bestLapSet = useAlignedTelemetry(bestLapIds, missingBestLap ? { step: 1 } : null).data;
  const outline = useTrackOutline(recap?.trackId, gameId).data;
  const corners = useTrackCorners(recap?.trackId, gameId).data;
  const sectorStarts = useSectorStarts(recap, gameId);
  const priorities = usePriorities(bestLapId, missingBestLap ? bestLapSet : alignedSet, corners, insights);
  const points = Array.isArray(outline) ? outline : outline?.points;
  const path = useMemo(() => (points ? buildTrackPath(points) : null), [points]);
  return { path, corners, sectorStarts, priorities };
}

function useSectorStarts(recap: SessionRecap | undefined, gameId: GameId) {
  const bounds = useTrackSectorBoundaries(recap?.trackId, gameId).data;
  return recap?.sectorStarts ?? (recap?.sectors?.length === 3 && bounds ? [0, bounds.s1End, bounds.s2End] : null);
}

function usePriorities(bestLapId: number | null, alignedSet: LapReview["aligned"]["data"], corners: Parameters<typeof cornerLabelsAt>[0] | undefined, insights: LapInsight[] | undefined) {
  return useMemo<Priority[]>(() => {
    if (bestLapId == null) return [];
    return selectPriorities(insights ?? []).map((insight) => {
      const frames = insightFrames(insight);
      const fractions = frames.flatMap((frame) => lapFractionOfFrame(alignedSet, bestLapId, frame) ?? []);
      return { insight, frame: frames[0], fraction: fractions[0] ?? null, corners: cornerLabelsAt(corners ?? [], fractions) };
    });
  }, [alignedSet, bestLapId, corners, insights]);
}
