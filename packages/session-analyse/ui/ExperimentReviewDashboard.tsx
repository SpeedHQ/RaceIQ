import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ExperimentVersionSummary } from "@raceiq/shared/racing/experiments/summary";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { type ComponentType, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReviewBaseline, ReviewExperiment, ReviewVersion } from "../contracts/ui";
import { CoachingView, supportsCoaching } from "./CoachingView";
import { ConsistencyView } from "./consistency/ConsistencyView";
import type { PreviewChange } from "./causes/CauseTree";
import { IssuesView } from "./IssuesView";
import { groupIssuesBySector } from "./issue-groups";
import { buildOpenLapContext } from "./open-lap-context";
import { OverviewView } from "./OverviewView";
import { type SessionAiChatProps, SessionChat } from "./SessionChat";
import { FillRest } from "./time-loss/FillRest";
import { TrackView } from "./TrackView";
import { type FocusLapDetail, useFocusLapDetail } from "./useFocusLapDetail";
import { type LapReview, useLapReview } from "./useLapReview";
import { ReviewHeader, type ReviewTab } from "./review/ReviewHeader";
import { SectorDetailView } from "./review/SectorDetailView";
import { CORNERS } from "./review/SectorRangeBreakdown";
import { useSelectedLapReview } from "./review/useSelectedLapReview";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";

interface ExperimentReviewDashboardProps {
  gameId: GameId;
  experimentName?: string;
  trackName?: string;
  carName?: string;
  /** The laps under review in driving order. */
  laps: LapMeta[];
  onBack?: () => void;
  test?: ReviewExperiment;
  summary?: ExperimentVersionSummary;
  /** Missing for a base version. */
  baseline?: ReviewBaseline;
  /** Set when the experiment works on another version than the open one. */
  activeVersion?: ReviewVersion;
  /** Shown on the consistency tab. The experiment owner loads it. */
  lineSpread?: LineSpreadTrace | null;
  /** The experiment's own chat. Without one the header has no chat button. */
  AiChat?: ComponentType<SessionAiChatProps>;
  onOpenLapContextChange?: (text: string | null) => void;
  /** Hands a setup change to the Setup Engineer chat. Without it, cause trees are read-only. */
  onPreviewChange?: (change: PreviewChange) => void;
}

type ReviewView = "overview" | "issues" | "track" | "time-loss" | "coaching" | `s${number}`;

/** Post-test review of one experiment version, with the view held in the `view` search param. */
export function ExperimentReviewDashboard({ gameId, experimentName, trackName, carName, laps, onBack, test, summary, baseline, activeVersion, lineSpread, AiChat, onOpenLapContextChange, onPreviewChange }: ExperimentReviewDashboardProps) {
  const navigate = useNavigate();
  const units = useUnits(gameId);
  const versionReview = useLapReview({ gameId, laps, mode: "experiment" });
  const review = useSelectedLapReview(versionReview);
  const detail = useFocusLapDetail(review);
  const { focusLap } = review;
  const requestedView = (useSearch({ strict: false }) as { view?: ReviewView }).view ?? "overview";
  const { view, sectorIndex } = resolveReviewView(requestedView, gameId, detail.sectorCount);
  const setView = (nextView: ReviewView) => void navigate({ to: ".", search: reviewViewSearch(nextView, focusLap?.id) });
  const selectLap = (lapId: number) => void navigate({ to: ".", replace: true, search: (previous: Record<string, unknown>) => ({ ...previous, lap: lapId }) });
  const chat = useReviewChat(AiChat != null && focusLap != null);

  const previewInChat = onPreviewChange && chat
    ? (change: PreviewChange) => {
        chat.show();
        onPreviewChange(change);
      }
    : undefined;

  useReportOpenLapContext({ review, detail, laps, test, activeVersion, temperatureUnit: units.temperatureUnit, onOpenLapContextChange });

  return (
    <div data-session-review="" data-chat-open={chat?.open ? "" : undefined} className="group/review flex min-h-full">
      <div className="@container/workspace flex min-w-0 flex-1 flex-col">
        <ReviewHeader
          {...reviewHeading({ test, experimentName, trackName })}
          tabs={reviewTabs(gameId)}
          activeTab={sectorIndex == null ? view : null}
          onSelectTab={(value) => setView(value as ReviewView)}
          onBack={onBack}
          chat={chat}
        >
          {focusLap && PICKS_LAP.test(view) && <ReviewLapPicker focusLap={focusLap} evaluationLaps={review.evaluationLaps} onSelectLap={selectLap} />}
        </ReviewHeader>
        {focusLap ? (
          <>
            {review.aligned.isError && <p role="alert" className="mx-4 mt-3.5 rounded-app-card bg-app-card px-4.5 py-3 text-app-subtext text-status-danger @4xl/workspace:mx-7">{m.review_load_selected_laps_error()}</p>}
            {view === "overview"
              ? <OverviewView review={review} focusLap={focusLap} detail={detail} test={test} summary={summary} baseline={baseline} onSelectLap={selectLap} onOpenSector={(sector) => setView(`s${sector + 1}`)} />
              : <ReviewDetailView view={view} sectorIndex={sectorIndex} versionReview={versionReview} review={review} detail={detail} focusLap={focusLap} lineSpread={lineSpread} onSelectView={setView} onPreviewChange={previewInChat} />}
          </>
        ) : (
          <section className="mx-4 mt-3.5 rounded-app-card bg-app-card px-5.5 pt-5 pb-6 @4xl/workspace:mx-7">
            <h2 className="text-app-heading font-medium text-app-text">{m.review_no_laps_yet()}</h2>
            <p className="mt-1.5 text-app-subtext text-app-text-muted">{m.review_empty_dashboard_hint()}</p>
          </section>
        )}
      </div>
      {AiChat && focusLap && chat?.open && <SessionChat AiChat={AiChat} lapId={focusLap.id} trackId={focusLap.trackId} trackName={trackName ?? ""} carName={carName ?? ""} onClose={chat.close} />}
    </div>
  );
}

function reviewHeading({ test, experimentName, trackName }: Pick<ExperimentReviewDashboardProps, "test" | "experimentName" | "trackName">) {
  return {
    title: test?.label ?? experimentName ?? trackName ?? m.experiment_review(),
    subtitle: test && experimentName ? m.review_experiment_version({ name: experimentName, version: test.version }) : trackName,
  };
}

/** The views about one lap. The overview has its own lap list; Consistency and Analyse show all evaluated laps. */
const PICKS_LAP = /^(issues|coaching|s\d+)$/;

function resolveReviewView(requestedView: ReviewView, gameId: GameId, sectorCount: number): { view: ReviewView; sectorIndex: number | null } {
  if (requestedView === "coaching" && !supportsCoaching(gameId)) return { view: "overview", sectorIndex: null };
  const requestedSector = /^s([1-9]\d*)$/.exec(requestedView)?.[1];
  if (!requestedSector) return { view: requestedView, sectorIndex: null };
  return Number(requestedSector) <= sectorCount ? { view: requestedView, sectorIndex: Number(requestedSector) - 1 } : { view: "overview", sectorIndex: null };
}

function reviewTabs(gameId: GameId): ReviewTab[] {
  return [
    { value: "overview", label: m.review_overview() },
    { value: "issues", label: m.review_issues() },
    ...(supportsCoaching(gameId) ? [{ value: "coaching", label: m.review_coaching() }] : []),
    { value: "time-loss", label: m.review_consistency() },
    { value: "track", label: m.label_analyse() },
  ];
}

function reviewViewSearch(view: ReviewView, focusLapId: number | undefined) {
  return (previous: Record<string, unknown>) => ({
    ...previous,
    view: view === "overview" ? undefined : view,
    lap: view === "track" ? undefined : typeof previous.lap === "number" ? previous.lap : focusLapId,
  });
}

function useReviewChat(available: boolean) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);
  return available ? { open, buttonRef, close, show: () => setOpen(true), onToggle: () => (open ? close() : setOpen(true)) } : null;
}

/** Tells the experiment chat what the user currently sees. */
function useReportOpenLapContext({ review, detail, laps, test, activeVersion, temperatureUnit, onOpenLapContextChange }: {
  review: LapReview;
  detail: FocusLapDetail;
  laps: LapMeta[];
  test: ReviewExperiment | undefined;
  activeVersion: ReviewVersion | undefined;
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
        activeVersion,
        cornerKeys: CORNERS,
        temperatureUnit,
      }),
    [focusLap, sectorTimes, laps, corners, issues, ranges, metric, test, activeVersion, temperatureUnit],
  );

  useEffect(() => {
    onOpenLapContextChange?.(openLapContext);
  }, [openLapContext, onOpenLapContextChange]);
}

function ReviewLapPicker({ focusLap, evaluationLaps, onSelectLap }: { focusLap: LapMeta; evaluationLaps: LapMeta[]; onSelectLap: (lapId: number) => void }) {
  const choices = evaluationLaps.some((lap) => lap.id === focusLap.id) ? evaluationLaps : [focusLap, ...evaluationLaps];
  return (
    <SearchSelect
      value={String(focusLap.id)}
      onChange={(value) => onSelectLap(Number(value))}
      options={choices.map((lap) => ({ value: String(lap.id), label: m.review_lap_time_label({ lap: lap.lapNumber, time: formatLapTime(lap.lapTime) }) }))}
      ariaLabel={m.review_select_lap()}
      className="w-48 min-w-0"
    />
  );
}

function ReviewDetailView({ view, sectorIndex, versionReview, review, detail, focusLap, lineSpread, onSelectView, onPreviewChange }: {
  view: ReviewView;
  sectorIndex: number | null;
  /** The evaluated laps, for the views that compare all of them. */
  versionReview: LapReview;
  review: LapReview;
  detail: FocusLapDetail;
  focusLap: LapMeta;
  lineSpread: LineSpreadTrace | null | undefined;
  onSelectView: (view: ReviewView) => void;
  onPreviewChange: ExperimentReviewDashboardProps["onPreviewChange"];
}) {
  const { gameId } = review;
  const { telemetry, sectorTimes, sectorCount, issues } = detail;
  if (view === "coaching") return <FillRest><CoachingView review={review} focusLap={focusLap} /></FillRest>;
  if (view === "time-loss") return <ConsistencyView review={versionReview} focusLap={versionReview.focusLap ?? focusLap} coaching={supportsCoaching(gameId) ? { to: ".", search: reviewViewSearch("coaching", focusLap.id) } : null} />;
  if (view === "track") return <TrackView review={versionReview} lineSpread={lineSpread} />;
  if (view === "issues") return <IssuesView detail={detail} onPreviewChange={onPreviewChange} />;
  if (sectorIndex == null) return null;
  return (
    <div className="grid gap-3.5 px-4 pt-3.5 pb-5 @4xl/workspace:px-7">
      <div className="max-w-full overflow-x-auto rounded-full">
        <ToggleGroup03 variant="pills" ariaLabel={m.review_sectors()} value={view} onValueChange={(value) => onSelectView(value as ReviewView)}
          options={Array.from({ length: sectorCount }, (_, index) => ({ value: `s${index + 1}`, label: m.review_sector({ sector: index + 1 }) }))} />
      </div>
      <div className="overflow-hidden rounded-app-card bg-app-card">
        <SectorDetailView gameId={gameId} telemetry={telemetry} sectorTimes={sectorTimes} sectorIndex={sectorIndex} trackId={focusLap.trackId} issues={groupIssuesBySector(issues, sectorTimes, telemetry.length).bySector[sectorIndex] ?? []} />
      </div>
    </div>
  );
}
