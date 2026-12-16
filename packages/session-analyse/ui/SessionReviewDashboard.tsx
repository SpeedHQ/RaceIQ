import type { GameId } from "@raceiq/shared/games/ids";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import { tryGetGame } from "@raceiq/shared/games/registry"
import { selectEvaluationLaps } from "@raceiq/analysis-core/racing/laps/review-selection";
import { stintStats } from "@raceiq/analysis-core/racing/laps/stint-stats";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSessionAnalyseHost } from "./host";
import type { ReviewExperiment, MetricKey, CornerKey } from "../contracts/ui";
import { SessionLapSelectionDialog } from "./SessionLapSelectionDialog";
import { resolveLapSelection } from "./lap-selection";
import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import { useSessionLineSpread } from "./queries";
import { SECTOR_COLOR_VARS } from "@raceiq/scene-3d/colors";
import { ArmHeadline, ReviewOverviewSkeleton, ReviewTrackStats } from "./OverviewSkeleton";
import { SessionRaceStrategy, StrategyStints } from "@raceiq/race-strategy/ui";
import { tireSnapshotFromAlignedTrace } from "./tire-snapshot";
import { semanticTuneSamplesFromAlignedTrace, wheelValue, type SemanticTuneSample } from "@raceiq/analysis-core/racing/laps/semantic-tune";
import { buildOpenLapContext } from "./open-lap-context";
import type { TuneReviewTrackTab } from "../contracts/search";
import { RACING_LINE_GAMES } from "../contracts/racing-line";
import { RacingLineTrendPanel, racingLineCornerLabel } from "./RacingLineTrendPanel";
import type { RacingLineMapOverlay } from "@raceiq/shared/racing/tracks/racing-line-overlay";
interface TuneReviewDashboardProps {
  gameId: GameId;
  trackName?: string;
  laps: LapMeta[];
  sessionId?: number;
  /** When set, renders a "Back to session" button in the toolbar. */
  /** Optional metadata row shown directly beneath review controls. */
  sessionLabel?: string;
  onBack?: () => void;
  onDrillIntoLap?: (lap: LapMeta) => void;
  stayOnSessionReview?: boolean;
  autoSelectLap?: boolean;
  test?: ReviewExperiment;
  experimentId?: number | null;
  lineSpread?: LineSpreadTrace | null;
  onOpenLapContextChange?: (text: string | null) => void;
}

type SectorView = `s${number}`;
type ReviewView = "overview" | "issues" | "track" | "analyse" | "coaching" | SectorView;

/**
 * TuneReviewDashboard — post-lap analysis for a finished lap, in the "sector
 * spine" layout: the session's sectors are the organising columns (time + where on
 * track), then the lap's detected issues, tyre state, and the Setup Engineer
 * recommendation. Everything is reconstructed from the selected lap's stored
 * telemetry — no live stream.
 */
export function SessionReviewDashboard({
  gameId,
  trackName,
  laps,
  sessionId,
  onBack,
  onDrillIntoLap,
  sessionLabel,
  stayOnSessionReview = false,
  test,
  experimentId,
  lineSpread,
  onOpenLapContextChange,
}: TuneReviewDashboardProps) {
  const {
    m, Button, SearchSelect, TireGrid, SectorDetailView, SectorMap, TrackFocusView, CoachingTrackMap, CoachingTraceChart, IssuePill, IRacingIncidentReport,
    bandColor, buildSectorRanges, CORNERS, CornerBars, sectorIndexForTelemetryIndex, METRICS,
    metricDisplayValue, tuneMetricValue, tuneMetricsFor, useTirePressureOptimal, useUnits,
    useAlignedTelemetry, useLapIssues, formatLapTime, usePersonalRacingLine, useLapRacingLines,
  } = useSessionAnalyseHost();
  const validLaps = useMemo(() => [...laps].filter((l) => l.isValid && isPaceLap(l.classification) && Number.isFinite(l.lapTime) && l.lapTime > 0 && !l.experimentExcluded).sort((a, b) => b.lapNumber - a.lapNumber), [laps]);
  const evaluationLaps = useMemo(() => selectEvaluationLaps(laps).chosen, [laps]);
  const search = useSearch({ strict: false }) as { lap?: number; laps?: string; primary?: number; view?: ReviewView; tab?: TuneReviewTrackTab };
  const { displayedLaps, selectionInvalid, primaryLapId, primaryLap } = resolveLapSelection({ laps, evaluationLaps, search, stayOnSessionReview });
  const displayedLapIds = useMemo(() => displayedLaps.map((lap) => lap.id), [displayedLaps]);
  const aligned = useAlignedTelemetry(selectionInvalid ? [] : displayedLapIds, selectionInvalid ? null : displayedLapIds.length ? { step: 1 } : null);
  const sessionSpread = useSessionLineSpread(
    sessionId ?? null,
    selectionInvalid ? [] : displayedLapIds,
    stayOnSessionReview && (search.view === "track" || search.view === "analyse") && (search.tab ?? "consistency") === "consistency",
  );
  const navigate = useNavigate();
  const [dialogOpen, setDialogOpen] = useState(false);
  const selectedLapId = stayOnSessionReview ? (primaryLap?.id ?? null) : search.lap;
  const focusLap = displayedLaps.find((l) => l.id === selectedLapId) ?? primaryLap;
  const racingLineSupported = (RACING_LINE_GAMES as readonly string[]).includes(gameId);
  const view = (stayOnSessionReview && search.view?.startsWith("s")) || (search.view === "coaching" && !racingLineSupported) ? "overview" : (search.view ?? "overview");
  const isTrackView = view === "track" || view === "analyse";
  const isCoachingView = view === "coaching";
  const tab = search.tab ?? "consistency";
  const isIssuesView = view === "issues";
  const [selectedCorner, setSelectedCorner] = useState<number | null>(null);
  const [coachingCursorFrac, setCoachingCursorFrac] = useState<number | null>(null);
  useEffect(() => {
    setSelectedCorner(null);
    setCoachingCursorFrac(null);
  }, [primaryLapId, focusLap?.trackId, focusLap?.carId, view]);
  const units = useUnits(gameId);
  const personalLine = usePersonalRacingLine(gameId, isCoachingView ? focusLap?.trackId : undefined, isCoachingView ? focusLap?.carId : undefined);
  const personalReady = personalLine.data?.status === "ready" ? personalLine.data : null;
  const overlayLapQueries = useLapRacingLines(gameId, useMemo(() => (isCoachingView ? [primaryLapId] : []), [isCoachingView, primaryLapId]), personalReady?.basis.lapSetHash);
  const primaryComparison = overlayLapQueries[0]?.data;
  const primaryCorners = primaryComparison?.status === "ready" ? primaryComparison.corners : null;
  const racingLineOverlay = useMemo<RacingLineMapOverlay | null>(() => {
    if (!isCoachingView || !personalReady) return null;
    return {
      line: personalReady.line,
      targets: personalReady.corners,
      primaryLap: primaryCorners,
      selectedCorner,
      onSelectCorner: setSelectedCorner,
      cornerLabel: (target) => racingLineCornerLabel(target),
      formatSpeed: (metresPerSecond) => `${Math.round(units.speed(metresPerSecond))} ${units.speedLabel}`,
      labels: {
        suggestedLine: m.racing_line_map_suggested_line(),
        yourLap: m.racing_line_map_your_lap(),
        brake: m.racing_line_map_brake(),
        apex: m.racing_line_map_apex(),
        fullThrottle: m.racing_line_map_full_throttle(),
        map2d: m.view_2d(),
        map3d: m.view_3d(),
      },
    };
  }, [isCoachingView, personalReady, primaryCorners, selectedCorner, units, m]);
  const bestLap = useMemo(() => validLaps.reduce<LapMeta | null>((best, lap) => (best == null || lap.lapTime < best.lapTime ? lap : best), null), [validLaps]);
  const lapOptions = useMemo(() => [...(isTrackView ? [{ value: "all", label: bestLap ? m.review_primary_lap_label({ lap: bestLap.lapNumber }) : m.review_primary_lap_label({ lap: "—" }) }] : []), ...evaluationLaps.map((l) => ({ value: String(l.id), label: m.review_lap_time_label({ lap: l.lapNumber, time: formatLapTime(l.lapTime) }) }))], [bestLap, isTrackView, evaluationLaps]);
  const setFocus = useCallback((id: number) => { void navigate({ search: (previous: Record<string, unknown>) => ({ ...previous, lap: id }) } as never); }, [navigate]);
  const setTrackTab = useCallback((nextTab: TuneReviewTrackTab) => { void navigate({ search: (previous: Record<string, unknown>) => ({ ...previous, view: stayOnSessionReview ? "analyse" : "track", tab: nextTab }) } as never); }, [navigate, stayOnSessionReview]);
  useEffect(() => {
    if (!stayOnSessionReview || search.laps != null || displayedLaps.length === 0) return;
    void navigate({ replace: true, search: (previous: Record<string, unknown>) => ({ ...previous, laps: displayedLapIds.join(","), primary: displayedLapIds[0] }) } as never);
  }, [displayedLapIds, displayedLaps.length, navigate, search.laps, stayOnSessionReview]);
  const selectedTrace = aligned.data?.laps.find((trace) => trace.lapId === focusLap?.id);
  const telemetry = useMemo(
    () => (selectedTrace ? semanticTuneSamplesFromAlignedTrace(selectedTrace, gameId, focusLap?.trackId, aligned.data?.nominalSpanMeters ?? 0) : []),
    [aligned.data, focusLap?.trackId, focusLap?.id, gameId, selectedTrace],
  );
  const sectorTimes = selectedTrace?.sectorTimes
    ? (() => {
        const times = selectedTrace.sectorTimes!;
        const starts = (selectedTrace.sectorStarts ?? []).filter((start) => Number.isFinite(start) && start > 0 && start < 1).slice(0, Math.max(0, times.length - 1));
        const boundaryIndices =
          starts.length === times.length - 1
            ? starts.map((start) => Math.round(start * Math.max(0, telemetry.length - 1)))
            : Array.from({ length: Math.max(0, times.length - 1) }, (_, index) => Math.round(((index + 1) * Math.max(0, telemetry.length - 1)) / times.length));
        return { times, boundaryIndices };
      })()
    : null;
  const sectorCount = sectorTimes?.times.length ?? 3;
  const corners = useMemo(() => (selectedTrace ? tireSnapshotFromAlignedTrace(selectedTrace) : null), [selectedTrace]);
  const game = tryGetGame(gameId);
  const tireHealthAvailable = telemetry.some((sample) => wheelValue(sample, "tireWearFraction", 0) != null);
  const reviewStats = useMemo(() => stintStats(displayedLaps), [displayedLaps]);
  const metrics = useMemo(() => tuneMetricsFor(telemetry), [telemetry]);
  const [metricKey, setMetricKey] = useState<MetricKey>("tireSurfaceTemp");
  const metric = metrics.find((candidate) => candidate.key === metricKey) ?? metrics[0] ?? METRICS[0];
  const ranges = useMemo(() => buildSectorRanges(telemetry, sectorTimes, metric), [telemetry, sectorTimes, metric]);
  const { data: issues } = useLapIssues(focusLap?.id ?? null);
  const pressureOptimal = useTirePressureOptimal(gameId, focusLap?.carId);

  // no position (lap-wide, e.g. average tyre pressure) go to the whole-lap strip.
  const issueGroups = useMemo(() => {
    const count = sectorTimes?.times.length ?? 3;
    const bySector: TuneIssue[][] = Array.from({ length: count }, () => []);
    const wholeLap: TuneIssue[] = [];
    const len = telemetry.length;
    const boundaries = sectorTimes && len > 1 ? sectorTimes.boundaryIndices.map((index) => index / (len - 1)) : Array.from({ length: count - 1 }, (_, index) => (index + 1) / count);
    for (const it of issues ?? []) {
      if (it.distanceFrac == null) {
        wholeLap.push(it);
        continue;
      }
      const sector = boundaries.findIndex((boundary) => it.distanceFrac! < boundary);
      bySector[sector < 0 ? count - 1 : sector].push(it);
    }
    return { bySector, wholeLap };
  }, [issues, telemetry.length, sectorTimes]);
  const issueMarkers = useMemo(() => {
    const seen = new Set<number>();
    return (issues ?? []).flatMap((issue) => {
      const fraction = issue.distanceFrac;
      if (fraction == null || !Number.isFinite(fraction) || seen.has(fraction)) return [];
      seen.add(fraction);
      const color = issue.severity === "critical" ? "var(--status-danger)" : issue.severity === "warn" ? "var(--status-warning)" : "var(--status-info)";
      return [{ fraction, color }];
    });
  }, [issues]);

  // Hover position: which sector column is being scrubbed, and the frame index.
  // Only the hovered sector's bars show the cursor line.
  const [hoverPos, setHoverPos] = useState<{ sector: number; idx: number } | null>(null);
  // An issue's location, marked on its sector map while its list item is hovered.
  const [markedIssue, setMarkedIssue] = useState<{ sector: number; frac: number } | null>(null);
  const requestedSector = /^s([1-9]\d*)$/.exec(view)?.[1];
  const parsedSectorIndex = requestedSector ? Number(requestedSector) - 1 : null;
  const sectorIndex = parsedSectorIndex != null && parsedSectorIndex < sectorCount ? parsedSectorIndex : null;
  const setView = (nextView: ReviewView) =>
    navigate({
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        view: nextView === "overview" ? undefined : stayOnSessionReview && nextView === "track" ? "analyse" : nextView,
        lap: stayOnSessionReview ? undefined : nextView === "track" ? undefined : typeof previous.lap === "number" ? previous.lap : focusLap?.id,
      }),
    } as never);
  const cursor = useMemo(() => {
    if (!hoverPos) return undefined;
    const f = telemetry[hoverPos.idx];
    if (!f) return undefined;
    return Object.fromEntries(CORNERS.map((corner, index) => [corner, tuneMetricValue(f, metric, index)]).filter(([, value]) => value !== undefined)) as Partial<Record<CornerKey, number>>;
  }, [hoverPos, telemetry, metric.key]);

  // Hover readout for the map: the selected metric's four corner values at the
  // cursor's point on the lap.
  const readout = useCallback(
    (frame: SemanticTuneSample) => {
      return CORNERS.map((corner, index) => {
        const value = tuneMetricValue(frame, metric, index);
        return {
          label: corner,
          value:
            value === undefined
              ? "—"
              : `${metric.quantity === "temperature" ? units.temp(value).toFixed(1) : value.toFixed(metric.key === "wear" ? 0 : 1)} ${metric.quantity === "temperature" ? units.tempLabel : metric.unit}`,
          color: value === undefined ? undefined : metric.semantic ? bandColor(value) : metric.accent,
        };
      });
    },
    [metric, units],
  );
  // the Setup Engineer chat "what the user currently sees" (rebuilt whenever
  // any of this changes, not captured once).
  const coachingTracePrimary = useMemo(
    () => {
      const trace = aligned.data?.laps.find((candidate) => candidate.lapId === primaryLapId);
      return trace && isCoachingView
        ? { lapNumber: trace.lapNumber, lapTime: trace.lapTime, frac: trace.frac, speedMps: trace.speedMps, brake: trace.brake }
        : null;
    },
    [aligned.data, isCoachingView, primaryLapId],
  );
  const openLapContext = useMemo(
    () =>
      buildOpenLapContext({
        focusLap,
        sectorTimes,
        laps,
        corners,
        issues,
        ranges,
        metric,
        test,
        cornerKeys: CORNERS,
        temperatureUnit: units.temperatureUnit,
      }),
    [focusLap, sectorTimes, laps, corners, issues, ranges, metric, test, units.temperatureUnit],
  );

  useEffect(() => {
    onOpenLapContextChange?.(openLapContext);
  }, [openLapContext, onOpenLapContextChange]);

  // No focus lap yet (empty session / ?laps= with nothing recorded): render the
  // overview skeleton — same spine layout, placeholder times/maps — so the page
  // reads as the review dashboard rather than a bare "no laps" message.
  if (!focusLap) {
    return (
      <>
        <ReviewOverviewSkeleton trackName={trackName} onBack={onBack} />
        {gameId === "iracing" && sessionId != null && <IRacingIncidentReport sessionId={sessionId} />}
      </>
    );
  }

  const isOverview = view === "overview";

  return (
    <div className="flex min-h-full flex-col">
      {/* ResponsiveWorkspace owns vertical scrolling for every review view. */}
      {/* Toolbar: lap picker + view switcher on the left, Setup Engineer on the right */}
      <div className="sticky top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-app-border bg-app-bg px-4 py-2.5">
          {onBack && (
            <Button variant="app-outline" size="app-sm" onClick={onBack}>
              {m.review_back_to_session()}
            </Button>
          )}
          {stayOnSessionReview ? (
            <Button variant="app-outline" size="app-sm" onClick={() => setDialogOpen(true)}>
              {m.review_selected_laps_primary({ count: displayedLaps.length, lap: primaryLap?.lapNumber ?? "—" })}
            </Button>
          ) : (
            <SearchSelect
              value={isTrackView ? String(focusLap.id) : String(focusLap.id)}
              onChange={(value) => setFocus(Number(value))}
              options={lapOptions}
              ariaLabel={m.review_select_lap()}
              className="w-56"
            />
          )}
          {onDrillIntoLap && focusLap && (
            <Button variant="app-primary" size="app-sm" onClick={() => onDrillIntoLap(focusLap)}>
              {m.analyse_lap_button({ lap: focusLap.lapNumber })}
            </Button>
          )}
          {focusLap && <span className={`text-sm ${focusLap.isValid ? "text-status-success" : "text-status-danger"}`} title={focusLap.isValid ? m.review_valid_lap() : m.review_invalid_lap()}>{focusLap.isValid ? "✓" : "!"}</span>}
          <div className="ml-auto flex gap-1">
            {([...(stayOnSessionReview ? ["overview", "issues", "analyse"] : ["overview", "issues", ...Array.from({ length: sectorCount }, (_, index) => `s${index + 1}` as SectorView), "track"]), ...(racingLineSupported ? ["coaching"] : [])] as ReviewView[]).map((v) => (
              <Button
                key={v}
                variant="app-ghost"
                size="app-sm"
                onClick={() => setView(v)}
                className={`!border text-xs ${(view === v || (stayOnSessionReview && v === "analyse" && isTrackView)) ? "border-app-accent text-app-accent bg-app-accent/10" : "border-app-border text-app-text-muted hover:text-app-text"}`}
              >
                {v === "overview" ? m.review_overview() : v === "issues" ? m.review_issues() : v === "track" || v === "analyse" ? m.label_analyse() : v === "coaching" ? m.review_coaching() : m.review_sector({ sector: v.slice(1) })}
              </Button>
            ))}
          </div>
        </div>
      <div className="flex-none bg-app-bg">
        {aligned.isError && !selectionInvalid && <p role="alert" className="border-b border-app-border px-4 py-2 text-sm text-status-danger">{m.review_load_selected_laps_error()}</p>}
        {selectionInvalid && <p role="alert" className="border-b border-app-border px-4 py-2 text-sm text-status-danger">{m.review_selected_laps_session_error()}</p>}

        {test && <ArmHeadline kind={test.kind} laps={validLaps} />}
        {isOverview && <ReviewTrackStats stats={reviewStats} issueCount={issues?.length ?? 0} />}

        {(test?.driverComment || test?.notes) && (
          <div className="border-b border-app-border px-4 py-2.5 space-y-2">
            {test?.driverComment && (
              <div>
                <div className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{m.review_driver_comment()}</div>
                <div className="text-xs text-app-text whitespace-pre-wrap">{test.driverComment}</div>
              </div>
            )}
            {test?.notes && (
              <div>
                <div className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{m.review_engineer_notes()}</div>
                <div className="text-xs text-app-text whitespace-pre-wrap">{test.notes}</div>
              </div>
            )}
          </div>
        )}

        {/* Sector spine (Overview only) — the "track display" itself, kept inside
          the sticky header so it and everything above it pin together. */}
        {isOverview && (
          <div className="border-b border-app-border">
            <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-app-border">
              <span className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{sessionLabel}</span>
              <div className="flex gap-1 flex-wrap justify-end">
                {metrics.map((m) => (
                  <Button
                    key={m.key}
                    variant="app-ghost"
                    size="app-sm"
                    onClick={() => setMetricKey(m.key)}
                    className={`!border text-app-compact ${m.key === metricKey ? "border-app-accent text-app-accent bg-app-accent/10" : "border-app-border text-app-text-muted hover:text-app-text"}`}
                  >
                    {m.label}
                  </Button>
                ))}
              </div>
            </div>
            <div className="border-b border-app-border px-3 py-2 text-app-micro text-app-text-dim">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-semibold uppercase tracking-wider text-app-text-muted">{m.review_legend()}</span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-2 w-3 rounded-sm border border-app-border bg-app-text-muted/40" aria-hidden="true" />
                  {m.review_range()}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-px w-3 bg-app-text-muted" aria-hidden="true" />
                  {m.review_median()}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="h-0.5 w-3 rounded bg-app-accent" aria-hidden="true" />
                  {m.review_current_map_value()}
                </span>
              </div>
            </div>
            <div className="grid grid-cols-1 @3xl/workspace:grid-cols-2">
              <div className="min-w-0 border-b border-app-border @3xl/workspace:border-b-0 @3xl/workspace:border-r">
                {telemetry.length > 0 ? (
                  <SectorMap
                    gameId={gameId}
                    telemetry={telemetry}
                    sectorTimes={sectorTimes}
                    showTimes={false}
                    trackId={focusLap.trackId}
                    issueMarkers={issueMarkers}
                    readout={readout}
                    onHover={(idx) =>
                      setHoverPos(
                        idx == null
                          ? null
                          : {
                              sector: sectorTimes ? sectorIndexForTelemetryIndex(idx, sectorTimes.boundaryIndices, sectorCount) : 0,
                              idx,
                            },
                      )
                    }
                    markFraction={markedIssue ? markedIssue.frac : null}
                  />
                ) : (
                  <div className="p-4 text-xs text-app-text-dim">{aligned.isLoading ? m.review_loading() : m.review_no_telemetry()}</div>
                )}
              </div>
              <div className="min-w-0 divide-y divide-app-border">
                {Array.from({ length: sectorCount }, (_, i) => `S${i + 1}`).map((label, i) => (
                  <div key={label} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-3 p-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="h-1 w-6 rounded" style={{ background: SECTOR_COLOR_VARS[i % SECTOR_COLOR_VARS.length] }} />
                        <span className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{label}</span>
                      </div>
                      <div className="mt-1 text-sm font-mono tabular-nums text-app-text">{sectorTimes && sectorTimes.times[i] > 0 ? formatLapTime(sectorTimes.times[i]) : "—"}</div>
                    </div>
                    {ranges ? (
                      <CornerBars
                        ranges={ranges.sectors[i]}
                        domain={ranges.domain}
                        metric={metric}
                        cursor={hoverPos?.sector === i ? cursor : undefined}
                        tempLabel={units.tempLabel}
                        temperatureUnit={units.temperatureUnit}
                      />
                    ) : (
                      <div className="text-xs text-app-text-dim">{m.review_no_telemetry()}</div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            {ranges && (
              <div className="px-4 py-1.5 text-app-compact text-app-text-dim border-t border-app-border">
                {metric.label}: bars span min→max, tick = average · shared scale {Math.round(metricDisplayValue(metric, ranges.domain[0], units.temperatureUnit))}–
                {Math.round(metricDisplayValue(metric, ranges.domain[1], units.temperatureUnit))} {metric.quantity === "temperature" ? units.tempLabel : metric.unit}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Detail body participates in the page scroll. */}
      <div className="min-h-0 flex-none overflow-visible">
        {isCoachingView ? (
          <div data-testid="coaching-view" className="grid min-w-0 grid-cols-1 gap-4 px-4 pb-4 @5xl/workspace:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <div className="min-w-0 @5xl/workspace:sticky @5xl/workspace:top-[2.8125rem] @5xl/workspace:self-start">
              {racingLineOverlay && (
                <CoachingTrackMap
                  gameId={gameId}
                  alignedSet={aligned.data}
                  trackId={focusLap.trackId}
                  primaryLapId={primaryLapId}
                  overlay={racingLineOverlay}
                  cursorFrac={coachingCursorFrac}
                  onCursorFrac={setCoachingCursorFrac}
                />
              )}
            </div>
            <div className="min-w-0 space-y-4">
              {personalReady && (
                <CoachingTraceChart
                  line={personalReady.line}
                  predictedLapTime={personalReady.predictedLapTime}
                  primary={coachingTracePrimary}
                  cursorFrac={coachingCursorFrac}
                  onCursorFrac={setCoachingCursorFrac}
                  labels={{
                    title: m.racing_line_chart_title(),
                    hoverHint: m.racing_line_chart_hover_hint(),
                    speed: `${m.label_speed()} (${units.speedLabel})`,
                    brake: `${m.label_braking()} (%)`,
                    acceleration: `${m.label_acceleration()} (m/s²)`,
                    delta: m.racing_line_chart_delta(),
                    timeLeftOnTable: m.racing_line_chart_time_left(),
                    suggestedLine: m.racing_line_map_suggested_line(),
                    primaryLap: m.racing_line_trend_lap({ lap: primaryLap?.lapNumber ?? "—" }),
                    formatSpeed: (metresPerSecond) => `${Math.round(units.speed(metresPerSecond))} ${units.speedLabel}`,
                    formatAccel: (mps2) => `${mps2.toFixed(1)} m/s²`,
                  }}
                />
              )}
              <RacingLineTrendPanel
                gameId={gameId}
                trackId={focusLap.trackId}
                carId={focusLap.carId}
                laps={displayedLaps}
                primaryLapId={primaryLapId}
                selectedCorner={selectedCorner}
                onSelectCorner={setSelectedCorner}
              />
            </div>
          </div>
        ) : isTrackView ? (
          <TrackFocusView
            gameId={gameId}
            alignedSet={aligned.data}
            lapIds={displayedLapIds}
            trackId={focusLap.trackId}
            primaryLapId={primaryLapId}
            experimentId={experimentId ?? test?.experimentId ?? null}
            activeTab={tab}
            lineSpreadOverride={sessionSpread.data ?? lineSpread}
            onActiveTabChange={setTrackTab}
          />
        ) : sectorIndex != null ? (
          <SectorDetailView gameId={gameId} telemetry={telemetry} sectorTimes={sectorTimes} sectorIndex={sectorIndex} trackId={focusLap.trackId} issues={issueGroups.bySector[sectorIndex]} />
        ) : isIssuesView ? (
          <div className="border-b border-app-border">
            <div className="px-4 pt-3 pb-1 text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{m.review_detected_from_telemetry()}</div>
            {!issues ? (
              <div className="px-4 pb-3 text-xs text-app-text-dim">{m.review_loading_issues()}</div>
            ) : issues.length === 0 ? (
              <div className="px-4 pb-3 text-xs text-app-text-dim">{m.review_no_issues_detected()}</div>
            ) : (
              <>
                {issueGroups.wholeLap.length > 0 && (
                  <div className="px-4 pb-2">
                    <div className="text-app-caption text-app-text-dim uppercase tracking-wider mb-1">{m.review_whole_lap()}</div>
                    <div className="flex flex-col gap-1">
                      {issueGroups.wholeLap.map((it) => <IssuePill key={`${it.kind}-${it.corner ?? ""}-${it.detail}`} issue={it} />)}
                    </div>
                  </div>
                )}
                <div className="grid grid-cols-1 @3xl/workspace:auto-cols-fr @3xl/workspace:grid-flow-col">
                  {Array.from({ length: sectorCount }, (_, i) => `S${i + 1}`).map((label, i) => (
                    <div key={label} className={`border-t border-app-border px-3 py-2 @3xl/workspace:border-t-0 ${i < sectorCount - 1 ? "border-app-border @3xl/workspace:border-r" : ""}`}>
                      <div className="sticky top-0 z-10 flex items-center gap-1.5 mb-1.5 bg-app-bg">
                        <span className="w-3 h-1 rounded" style={{ background: SECTOR_COLOR_VARS[i % SECTOR_COLOR_VARS.length] }} />
                        <span className="text-app-caption text-app-text-muted uppercase tracking-wider">{m.review_sector({ sector: i + 1 })}</span>
                      </div>
                      {issueGroups.bySector[i].length === 0 ? <div className="text-app-compact text-app-text-dim">{m.review_no_issues()}</div> : (
                        <div className="flex flex-col gap-1.5">
                          {issueGroups.bySector[i].map((it) => <IssuePill key={`${it.kind}-${it.corner ?? ""}-${it.detail}`} issue={it} onHover={(f) => setMarkedIssue(f == null ? null : { sector: i, frac: f })} />)}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <>

            {gameId === "iracing" ? (
              sessionId != null && <IRacingIncidentReport sessionId={sessionId} />
            ) : (
              <div>
                <div>
                  {corners ? (
                    <TireGrid
                      title={m.analyse_tires_end_of_lap()}
                      corners={corners}
                      healthThresholds={game?.tireHealthThresholds ?? { green: 0.85, yellow: 0.7 }}
                      tempThresholds={{ blue: 70, orange: 100, red: 110 }}
                      pressureOptimal={pressureOptimal}
                      brakeTempThresholds={game?.brakeTempThresholds}
                      healthAvailable={tireHealthAvailable}
                    />
                  ) : (
                    <div className="p-3 text-xs text-app-text-dim">{aligned.isLoading ? m.review_loading_tyre_state() : m.review_no_stored_telemetry()}</div>
                  )}
                </div>
              </div>
            )}
            {isOverview && stayOnSessionReview && sessionId != null && (
              <>
                <SessionRaceStrategy key={`strategy-${gameId}:${sessionId}`} gameId={gameId} sessionId={sessionId} laps={laps} />
                <StrategyStints key={`stints-${gameId}:${sessionId}`} gameId={gameId} sessionId={sessionId} />
              </>
            )}
          </>
        )}
      </div>
      {stayOnSessionReview && (
        <SessionLapSelectionDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          laps={laps}
          selectedLapIds={displayedLapIds}
          primaryLapId={primaryLapId}
          onApply={({ lapIds, primaryLapId: nextPrimary }) =>
            void navigate({ search: (previous: Record<string, unknown>) => ({ ...previous, laps: lapIds.join(","), primary: nextPrimary }) } as never)
          }
        />
      )}
    </div>
  );
}
