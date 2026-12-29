import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import type { GameId } from "@raceiq/shared/games/ids";
import { isPaceLap } from "@raceiq/shared/racing/lap-classification";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ComponentProps, useEffect, useMemo } from "react";
import type { ReviewExperiment } from "../contracts/ui";
import type { PreviewChange } from "./causes/CauseTree";
import { CoachingView, supportsCoaching } from "./CoachingView";
import { IssuesView } from "./IssuesView";
import { groupIssuesBySector } from "./issue-groups";
import { buildOpenLapContext } from "./open-lap-context";
import { ArmHeadline, ReviewOverviewSkeleton } from "./OverviewSkeleton";
import { OverviewView } from "./OverviewView";
import { FillRest } from "./time-loss/FillRest";
import { TimeLossView } from "./time-loss/TimeLossView";
import { TrackView } from "./TrackView";
import { type FocusLapDetail, useFocusLapDetail } from "./useFocusLapDetail";
import { type LapReview, useLapReview } from "./useLapReview";
import { SectorDetailView } from "./review/SectorDetailView";
import { CORNERS } from "./review/SectorRangeBreakdown";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Button } from "@raceiq/client-ui/button";
import { cn } from "@raceiq/frontend-pure/class-names";

interface ExperimentReviewDashboardProps {
  gameId: GameId;
  trackName?: string;
  laps: LapMeta[];
  onBack?: () => void;
  test?: ReviewExperiment;
  /** Shown on the consistency tab. The experiment owner loads it. */
  lineSpread?: LineSpreadTrace | null;
  onOpenLapContextChange?: (text: string | null) => void;
  /** Hands a setup change to the Setup Engineer chat. Without it, cause trees are read-only. */
  onPreviewChange?: (change: PreviewChange) => void;
}

type ReviewView = "overview" | "issues" | "track" | "time-loss" | "coaching" | `s${number}`;

/** Post-test review of one experiment version, with the view held in the `view` search param beside the persistent engineer chat. */
export function ExperimentReviewDashboard({ gameId, trackName, laps, onBack, test, lineSpread, onOpenLapContextChange, onPreviewChange }: ExperimentReviewDashboardProps) {
  const navigate = useNavigate();
  const units = useUnits(gameId);
  const review = useLapReview({ gameId, laps, mode: "experiment" });
  const detail = useFocusLapDetail(review);
  const { evaluationLaps, focusLap, aligned } = review;
  const { sectorCount } = detail;
  const requestedView = (useSearch({ strict: false }) as { view?: ReviewView }).view ?? "overview";
  const { view, sectorIndex } = resolveReviewView(requestedView, gameId, sectorCount);
  const { validLaps, bestLap } = usePaceLaps(laps);
  const setView = (nextView: ReviewView) => navigate({ search: reviewViewSearch(nextView, focusLap?.id) } as never);

  useReportOpenLapContext({ review, detail, laps, test, temperatureUnit: units.temperatureUnit, onOpenLapContextChange });

  if (!focusLap) return <ReviewOverviewSkeleton trackName={trackName} onBack={onBack} />;

  return (
    <div className={cn("flex min-h-full flex-col", view === "time-loss" && "@4xl/workspace:h-[calc(100vh-5.5rem)]")}>
      <ReviewToolbar
        gameId={gameId}
        view={view}
        sectorCount={sectorCount}
        focusLap={focusLap}
        evaluationLaps={evaluationLaps}
        bestLapNumber={bestLap?.lapNumber}
        onBack={onBack}
        onSelectLap={(lapId) => void navigate({ search: (previous: Record<string, unknown>) => ({ ...previous, lap: lapId }) } as never)}
        onSelectView={setView}
      />
      {aligned.isError && <p role="alert" className="border-b border-app-border px-4 py-2 text-sm text-status-danger">{m.review_load_selected_laps_error()}</p>}
      {test && <ArmHeadline kind={test.kind} laps={validLaps} />}
      <ReviewBody view={view} sectorIndex={sectorIndex} review={review} detail={detail} focusLap={focusLap} gameId={gameId} lineSpread={lineSpread} test={test} onPreviewChange={onPreviewChange} />
    </div>
  );
}

function resolveReviewView(requestedView: ReviewView, gameId: GameId, sectorCount: number): { view: ReviewView; sectorIndex: number | null } {
  const view = requestedView === "coaching" && !supportsCoaching(gameId) ? "overview" : requestedView;
  const requestedSector = /^s([1-9]\d*)$/.exec(view)?.[1];
  const sectorIndex = requestedSector && Number(requestedSector) <= sectorCount ? Number(requestedSector) - 1 : null;
  return { view, sectorIndex };
}

function reviewViewLabel(view: ReviewView) {
  switch (view) {
    case "overview": return m.review_overview();
    case "issues": return m.review_issues();
    case "track": return m.label_analyse();
    case "coaching": return m.review_coaching();
    case "time-loss": return m.time_loss_title();
    default: return m.review_sector({ sector: view.slice(1) });
  }
}

/** Laps that count towards pace, newest first, and the fastest of them. */
function usePaceLaps(laps: LapMeta[]) {
  const validLaps = useMemo(() => laps.filter((l) => l.isValid && isPaceLap(l.classification) && Number.isFinite(l.lapTime) && l.lapTime > 0 && !l.experimentExcluded).sort((a, b) => b.lapNumber - a.lapNumber), [laps]);
  const bestLap = useMemo(() => validLaps.reduce<LapMeta | null>((best, lap) => (best == null || lap.lapTime < best.lapTime ? lap : best), null), [validLaps]);
  return { validLaps, bestLap };
}

function reviewViewSearch(view: ReviewView, focusLapId: number | undefined) {
  return (previous: Record<string, unknown>) => ({
    ...previous,
    view: view === "overview" ? undefined : view,
    lap: view === "track" ? undefined : typeof previous.lap === "number" ? previous.lap : focusLapId,
  });
}

/** Tells the Setup Engineer chat what the user currently sees. */
function useReportOpenLapContext({ review, detail, laps, test, temperatureUnit, onOpenLapContextChange }: {
  review: LapReview;
  detail: FocusLapDetail;
  laps: LapMeta[];
  test: ReviewExperiment | undefined;
  temperatureUnit: Parameters<typeof buildOpenLapContext>[0]["temperatureUnit"];
  onOpenLapContextChange: ExperimentReviewDashboardProps["onOpenLapContextChange"];
}) {
  const { focusLap } = review;
  const { sectorTimes, corners, issues, ranges, metric } = detail;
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
        temperatureUnit,
      }),
    [focusLap, sectorTimes, laps, corners, issues, ranges, metric, test, temperatureUnit],
  );

  useEffect(() => {
    onOpenLapContextChange?.(openLapContext);
  }, [openLapContext, onOpenLapContextChange]);
}

function ReviewLapPicker({ view, focusLap, evaluationLaps, bestLapNumber, onSelectLap }: {
  view: ReviewView;
  focusLap: LapMeta;
  evaluationLaps: LapMeta[];
  bestLapNumber: number | undefined;
  onSelectLap: (lapId: number) => void;
}) {
  const lapOptions = [
    ...(view === "track" ? [{ value: "all", label: m.review_primary_lap_label({ lap: bestLapNumber ?? "—" }) }] : []),
    ...evaluationLaps.map((lap) => ({ value: String(lap.id), label: m.review_lap_time_label({ lap: lap.lapNumber, time: formatLapTime(lap.lapTime) }) })),
  ];
  const mark = focusLap.isValid
    ? { color: "text-status-success", title: m.review_valid_lap(), symbol: "✓" }
    : { color: "text-status-danger", title: m.review_invalid_lap(), symbol: "!" };
  return (
    <>
      <SearchSelect
        value={String(focusLap.id)}
        onChange={(value) => onSelectLap(Number(value))}
        options={lapOptions}
        ariaLabel={m.review_select_lap()}
        className="w-56"
      />
      <span className={`text-sm ${mark.color}`} title={mark.title}>{mark.symbol}</span>
    </>
  );
}

function ReviewToolbar({ gameId, view, sectorCount, focusLap, evaluationLaps, bestLapNumber, onBack, onSelectLap, onSelectView }: {
  gameId: GameId;
  view: ReviewView;
  sectorCount: number;
  focusLap: LapMeta;
  evaluationLaps: LapMeta[];
  bestLapNumber: number | undefined;
  onBack: (() => void) | undefined;
  onSelectLap: (lapId: number) => void;
  onSelectView: (view: ReviewView) => void;
}) {
  const views: ReviewView[] = ["overview", "issues", ...Array.from({ length: sectorCount }, (_, index) => `s${index + 1}` as const), "track", "time-loss", ...(supportsCoaching(gameId) ? ["coaching" as const] : [])];
  return (
    <div className="sticky top-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-app-border bg-app-bg px-4 py-2.5">
      {onBack && <Button variant="app-outline" size="app-sm" onClick={onBack}>{m.review_back_to_session()}</Button>}
      {view !== "time-loss" && <ReviewLapPicker view={view} focusLap={focusLap} evaluationLaps={evaluationLaps} bestLapNumber={bestLapNumber} onSelectLap={onSelectLap} />}
      <div className="ml-auto flex flex-wrap gap-1">
        {views.map((candidate) => (
          <Button key={candidate} variant="app-ghost" size="app-sm" onClick={() => onSelectView(candidate)} className={`!border text-xs ${view === candidate ? "border-app-accent text-app-accent bg-app-accent/10" : "border-app-border text-app-text-muted hover:text-app-text"}`}>
            {reviewViewLabel(candidate)}
          </Button>
        ))}
      </div>
    </div>
  );
}

function ReviewBody({ test, ...props }: ComponentProps<typeof ReviewDetailView> & { test: ReviewExperiment | undefined }) {
  const notes = <ReviewNotes test={test} />;
  if (props.view === "overview") return <div className="p-3 @3xl/workspace:p-4"><OverviewView review={props.review} detail={props.detail}>{notes}</OverviewView></div>;
  return (
    <>
      {notes}
      <ReviewDetailView {...props} />
    </>
  );
}

function ReviewDetailView({ view, sectorIndex, review, detail, focusLap, gameId, lineSpread, onPreviewChange }: {
  view: ReviewView;
  sectorIndex: number | null;
  review: LapReview;
  detail: FocusLapDetail;
  focusLap: LapMeta;
  gameId: GameId;
  lineSpread?: LineSpreadTrace | null;
  onPreviewChange: ExperimentReviewDashboardProps["onPreviewChange"];
}) {
  const { telemetry, sectorTimes, issues } = detail;
  if (view === "coaching") return <CoachingView review={review} focusLap={focusLap} />;
  if (view === "time-loss") return <FillRest><TimeLossView key={focusLap.id} review={review} focusLap={focusLap} /></FillRest>;
  if (view === "track") return <TrackView review={review} lineSpread={lineSpread} />;
  if (view === "issues") return <IssuesView detail={detail} onPreviewChange={onPreviewChange} />;
  if (sectorIndex == null) return null;
  return <SectorDetailView gameId={gameId} telemetry={telemetry} sectorTimes={sectorTimes} sectorIndex={sectorIndex} trackId={focusLap.trackId} issues={groupIssuesBySector(issues, sectorTimes, telemetry.length).bySector[sectorIndex] ?? []} />;
}

function ReviewNotes({ test }: { test: ReviewExperiment | undefined }) {
  if (!test?.driverComment && !test?.notes) return null;
  return (
    <div className="border-b border-app-border px-4 py-2.5 space-y-2">
      {test.driverComment && <ReviewNote title={m.review_driver_comment()} text={test.driverComment} />}
      {test.notes && <ReviewNote title={m.review_engineer_notes()} text={test.notes} />}
    </div>
  );
}

function ReviewNote({ title, text }: { title: string; text: string }) {
  return (
    <div>
      <div className="text-app-compact font-semibold text-app-text-muted uppercase tracking-wider">{title}</div>
      <div className="text-xs text-app-text whitespace-pre-wrap">{text}</div>
    </div>
  );
}
