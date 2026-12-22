import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import { SessionRaceStrategy, StrategyStints } from "@raceiq/race-strategy/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import { Link } from "@tanstack/react-router";
import { useMemo, type ReactNode } from "react";
import type { SessionAnalyseMessages } from "../contracts/messages";
import type { SessionAnalyseHost } from "../contracts/ui";
import { buildTrackPath, cornerLabelsAt, insightFrames, lapFractionOfFrame, selectPriorities, type Point } from "./debrief-model";
import { useSessionAnalyseHost } from "./host";
import { useSessionReview } from "./SessionReviewLayout";
import type { LapReview } from "./useLapReview";

type Sectors = NonNullable<SessionRecap["sectors"]>;

const SECTOR_COLORS: Record<Sectors[number]["status"], string> = {
  record: "var(--lap-record)",
  "session-best": "var(--lap-pace-on-target)",
  lost: "var(--lap-pace-off-target)",
};

interface Priority {
  insight: LapInsight;
  frame: number | undefined;
  fraction: number | null;
  corners: string[];
}

export function SessionDebriefRoute() {
  const { sessionId, review, basePath } = useSessionReview();
  const { gameId, laps } = review;
  const alignedSet = review.aligned.data;
  const { m, IRacingIncidentReport, useSessionRecap, useLapInsights } = useSessionAnalyseHost();
  const recapQuery = useSessionRecap(sessionId, gameId);
  const recap = recapQuery.data;
  const bestLapId = recap?.bestLapId ?? null;
  const insightsQuery = useLapInsights(bestLapId);
  const { outline, sectorStarts, priorities } = useDebriefTrackData(recap, gameId, alignedSet, insightsQuery.data);
  return (
    <div data-testid="session-debrief">
      {recap ? (
        <>
          <DebriefHeadline recap={recap} />
          <div className="grid grid-cols-1 border-b border-app-border @4xl/workspace:grid-cols-[1.15fr_1fr]">
            <DebriefSection title={m.review_debrief_work_on_next()} hint={m.review_debrief_work_on_next_hint()}>
              <WorkOnNext gameId={gameId} sessionId={sessionId} bestLapId={bestLapId} insightsQuery={insightsQuery} priorities={priorities} analysePath={`${basePath}/track`} />
            </DebriefSection>
            {recap.sectors && (
              <DebriefSection title={m.review_debrief_where_time_went()} hint={m.review_debrief_where_time_went_hint()} className="border-t border-app-border @4xl/workspace:border-t-0 @4xl/workspace:border-l">
                <SectorLossMap sectors={recap.sectors} sectorStarts={sectorStarts} outline={outline} priorities={priorities} />
              </DebriefSection>
            )}
          </div>
          <PaceChart gameId={gameId} recap={recap} laps={laps} />
        </>
      ) : (
        <div className="p-4">
          <SectionStatus isError={recapQuery.isError} onRetry={() => void recapQuery.refetch()} />
        </div>
      )}
      <StrategyStints key={`stints-${gameId}:${sessionId}`} gameId={gameId} sessionId={sessionId} />
      <SessionRaceStrategy key={`strategy-${gameId}:${sessionId}`} gameId={gameId} sessionId={sessionId} laps={laps} />
      {gameId === "iracing" && <IRacingIncidentReport sessionId={sessionId} />}
    </div>
  );
}

function useDebriefTrackData(recap: SessionRecap | undefined, gameId: GameId, alignedSet: LapReview["aligned"]["data"], insights: LapInsight[] | undefined) {
  const { useTrackOutline, useTrackCorners } = useSessionAnalyseHost();
  const bestLapId = recap?.bestLapId ?? null;
  const outline = useTrackOutline(recap?.trackId, gameId).data;
  const corners = useTrackCorners(recap?.trackId, gameId).data;
  const sectorStarts = useSectorStarts(recap, gameId);
  const priorities = usePriorities(bestLapId, alignedSet, corners, insights);
  return { outline: Array.isArray(outline) ? outline : outline?.points, sectorStarts, priorities };
}

function useSectorStarts(recap: SessionRecap | undefined, gameId: GameId) {
  const { useTrackSectorBoundaries } = useSessionAnalyseHost();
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

function WorkOnNext({ gameId, sessionId, bestLapId, insightsQuery, priorities, analysePath }: {
  gameId: GameId;
  sessionId: number;
  bestLapId: number | null;
  insightsQuery: ReturnType<SessionAnalyseHost["useLapInsights"]>;
  priorities: Priority[];
  analysePath: string;
}) {
  const { m } = useSessionAnalyseHost();
  if (bestLapId == null) return <p className="text-sm text-app-text-muted">{m.review_no_valid_laps()}</p>;
  if (!insightsQuery.data) return <SectionStatus isError={insightsQuery.isError} onRetry={() => void insightsQuery.refetch()} />;
  return <PriorityList gameId={gameId} sessionId={sessionId} lapId={bestLapId} priorities={priorities} analysePath={analysePath} />;
}

function SectionStatus({ isError, onRetry }: { isError: boolean; onRetry: () => void }) {
  const { m, Button } = useSessionAnalyseHost();
  if (!isError) return <p role="status" className="text-sm text-app-text-muted">{m.review_loading()}</p>;
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-status-danger">
      {m.review_debrief_load_error()}
      <Button variant="app-outline" size="app-sm" onClick={onRetry}>{m.label_retry()}</Button>
    </div>
  );
}

function DebriefSection({ title, hint, className = "", children }: { title: string; hint: string; className?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className={`min-w-0 p-4 ${className}`}>
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="text-app-heading font-semibold text-app-text">{title}</h2>
        <span className="text-app-detail text-app-text-muted">{hint}</span>
      </div>
      {children}
    </section>
  );
}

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

function DebriefHeadline({ recap }: { recap: SessionRecap }) {
  const { m, formatLapTime } = useSessionAnalyseHost();
  const personalBest = personalBestText(m, recap);
  const { theoretical, consistency } = recap;
  const facts = [
    { label: m.recap_theoretical_best(), value: theoretical ? formatLapTime(theoretical.sumSec) : "—", sub: theoretical ? `${theoretical.deltaToBestSec.toFixed(3)} s ${m.recap_left_on_table()}` : null },
    { label: m.recap_consistency(), value: consistency ? `±${consistency.stdDevSec.toFixed(2)} s` : "—", sub: consistency ? `${consistency.rating}/5` : m.review_debrief_consistency_needs_laps() },
    { label: m.recap_laps(), value: `${recap.lapsValid}/${recap.lapsTotal}`, sub: null },
    { label: m.recap_time_on_track(), value: formatMinutes(recap.timeOnTrackSec), sub: null },
  ];
  return (
    <section aria-label={m.recap_best_lap()} className="border-b border-app-border p-4">
      <h1 className="text-app-title font-semibold text-app-text">{recap.trackName}</h1>
      <p className="text-app-detail text-app-text-muted">{[recap.carName, ...weatherText(m, recap.weather)].join(" · ")}</p>
      <div className="mt-3 flex flex-wrap items-end justify-between gap-x-12 gap-y-4">
        <div>
          <div data-testid="debrief-best-lap" className="font-mono text-4xl tabular-nums text-app-text">{recap.bestLapSec == null ? "—" : formatLapTime(recap.bestLapSec)}</div>
          {personalBest && <div className={`text-app-subtext ${recap.personalBest?.isNew ? "text-status-success" : "text-app-text-muted"}`}>{personalBest}</div>}
        </div>
        <dl className="flex flex-wrap gap-x-9 gap-y-4">
          {facts.map((fact) => (
            <div key={fact.label}>
              <dt className="text-app-detail text-app-text-muted">{fact.label}</dt>
              <dd className="font-mono text-app-title tabular-nums text-app-text">{fact.value}</dd>
              {fact.sub && <dd className="text-app-label text-app-text-muted">{fact.sub}</dd>}
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function PriorityList({ gameId, sessionId, lapId, priorities, analysePath }: { gameId: GameId; sessionId: number; lapId: number; priorities: Priority[]; analysePath: string }) {
  const { m, getGameRoute } = useSessionAnalyseHost();
  if (priorities.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm text-app-text-muted">
        {m.review_debrief_no_findings()}
        <Link to={analysePath as never} search={true as never} className="text-app-accent hover:underline focus-visible:outline-2 focus-visible:outline-app-accent">{m.review_debrief_open_analyse()}</Link>
      </div>
    );
  }
  return (
    <ol data-testid="debrief-priorities" className="divide-y divide-app-border border-t border-app-border">
      {priorities.map(({ insight, frame, corners }, index) => (
        <li key={insight.id} className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-4 @lg/workspace:grid-cols-[1.5rem_minmax(0,1fr)_auto_auto]">
          <span className="font-mono text-app-title text-app-accent">{index + 1}</span>
          <div className="min-w-0">
            <div className="font-semibold text-app-text">{corners.length > 0 ? `${corners.slice(0, 3).join(", ")}${corners.length > 3 ? "…" : ""}: ${insight.label}` : insight.label}</div>
            <div className="text-app-detail text-app-text-muted">{insight.detail}</div>
          </div>
          <span className="font-mono tabular-nums" style={{ color: SECTOR_COLORS.lost }}>{insight.timeLossS ? `${insight.timeLossS.toFixed(2)} s` : ""}</span>
          <Link
            to={`${getGameRoute(gameId)}/sessions/${sessionId}/replay/${lapId}` as never}
            search={{ cursor: frame } as never}
            aria-label={`${m.review_debrief_view_lap()}: ${insight.label}`}
            className="col-start-2 text-app-subtext text-app-accent hover:underline focus-visible:outline-2 focus-visible:outline-app-accent @lg/workspace:col-start-auto"
          >
            {m.review_debrief_view_lap()} →
          </Link>
        </li>
      ))}
    </ol>
  );
}

function SectorLossMap({ sectors, sectorStarts, outline, priorities }: { sectors: Sectors; sectorStarts: number[] | null; outline: Point[] | undefined; priorities: Priority[] }) {
  const { m } = useSessionAnalyseHost();
  const path = useMemo(() => (outline ? buildTrackPath(outline) : null), [outline]);
  const starts = sectorStarts?.length === sectors.length ? sectorStarts : null;
  const statusLabel = { record: m.recap_sector_record, "session-best": m.recap_sector_session_best, lost: m.recap_sector_lost };
  return (
    <>
      {path && (
        <svg data-testid="debrief-track-map" viewBox={path.viewBox} role="img" aria-label={m.review_debrief_where_time_went()} className="h-72 w-full">
          {starts ? (
            sectors.map((sector, index) => (
              <polyline key={sector.index} points={path.section(starts[index]!, starts[index + 1] ?? 1)} fill="none" stroke={SECTOR_COLORS[sector.status]} strokeWidth={6} strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
            ))
          ) : (
            <polyline points={path.section(0, 1)} fill="none" stroke="var(--app-text-dim)" strokeWidth={6} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          )}
          {priorities.map(({ insight, fraction }, index) => {
            if (fraction == null) return null;
            const point = path.at(fraction);
            return (
              <g key={insight.id}>
                <circle cx={point.x} cy={point.z} r={path.span * 0.03} fill="var(--app-bg)" stroke="var(--app-accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                <text x={point.x} y={point.z} textAnchor="middle" dominantBaseline="central" fontSize={path.span * 0.036} fill="var(--app-text)">{index + 1}</text>
              </g>
            );
          })}
        </svg>
      )}
      <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-app-detail">
        {sectors.map((sector) => (
          <li key={sector.index} className="flex items-center gap-2">
            <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: SECTOR_COLORS[sector.status] }} />
            <span className="text-app-text">S{sector.index}</span>
            <span className="font-mono tabular-nums text-app-text">{sector.bestLapSec.toFixed(3)}</span>
            <span className="text-app-text-muted">{statusLabel[sector.status]()}{sector.status === "lost" && ` +${(sector.bestLapSec - sector.sessionBestSec).toFixed(3)}`}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

const CHART_TOP = 12;
const CHART_RANGE = 70;

function PaceChart({ gameId, recap, laps }: { gameId: GameId; recap: SessionRecap; laps: LapMeta[] }) {
  const { m, formatLapTime, getGameRoute } = useSessionAnalyseHost();
  const timed = recap.sparkline.filter((lap) => lap.lapTimeSec > 0);
  const validTimes = timed.filter((lap) => lap.isValid).map((lap) => lap.lapTimeSec);
  if (validTimes.length === 0) return null;
  const openable = new Set(laps.map((lap) => lap.id));
  const fastest = Math.min(...validTimes);
  const slowest = Math.max(...validTimes);
  const range = slowest - fastest || 1;
  const points = timed.map((lap, index) => ({
    lap,
    left: ((index + 0.5) / timed.length) * 100,
    // Invalid laps can be arbitrarily long or short, so they sit at the edge of the valid range instead of flattening the scale.
    top: Math.min(CHART_TOP + CHART_RANGE, Math.max(CHART_TOP / 2, CHART_TOP + ((slowest - lap.lapTimeSec) / range) * CHART_RANGE)),
  }));
  return (
    <DebriefSection title={m.recap_pace()} hint={m.review_debrief_pace_hint()}>
      <div className="overflow-x-auto">
        <div className="relative h-44" style={{ minWidth: `${timed.length * 1.75}rem` }}>
          <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full">
            <polyline points={points.filter(({ lap }) => lap.isValid).map(({ left, top }) => `${left},${top}`).join(" ")} fill="none" stroke="var(--app-accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          </svg>
          {points.map(({ lap, left, top }) => {
            const time = formatLapTime(lap.lapTimeSec);
            const label = (lap.isValid ? m.review_debrief_open_lap : m.review_debrief_open_invalid_lap)({ lap: lap.lapNumber, time });
            const isBest = lap.lapId === recap.bestLapId;
            const dot = <span className={`rounded-full ${isBest ? "size-4 bg-status-success" : lap.isValid ? "size-2.5 bg-app-accent" : "size-2.5 border-2 border-app-text-dim bg-app-bg"}`} />;
            const position = { left: `${left}%`, top: `${top}%` };
            const className = "absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full";
            return (
              <div key={lap.lapId}>
                {openable.has(lap.lapId) ? (
                  <Link to={`${getGameRoute(gameId)}/sessions/${recap.sessionId}/replay/${lap.lapId}` as never} aria-label={label} title={`${lap.lapNumber}: ${time}`} style={position} className={`${className} hover:bg-app-accent/20 focus-visible:outline-2 focus-visible:outline-app-accent`}>{dot}</Link>
                ) : (
                  <span title={`${lap.lapNumber}: ${time}`} style={position} className={className}>{dot}</span>
                )}
                <span aria-hidden="true" className="absolute bottom-0 -translate-x-1/2 font-mono text-app-compact text-app-text-muted" style={{ left: `${left}%` }}>{lap.lapNumber}</span>
              </div>
            );
          })}
        </div>
      </div>
    </DebriefSection>
  );
}
