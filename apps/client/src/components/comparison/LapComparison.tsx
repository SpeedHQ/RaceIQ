import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { GameId } from "@raceiq/shared/games/ids";
import { useLapComparison, useLaps } from "@raceiq/client-platform/hooks/laps";
import type { LapReplayParts } from "@raceiq/client-platform/hooks/replay-parts";
import { useNavigate } from "@tanstack/react-router";
import { type ComponentProps, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { usePrefetchReplayTrackBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { compareTrackFromSearch, type CompareBodyView, type CompareSearch } from "@raceiq/client-platform/routes/game-routes";
import { m } from "@raceiq/client-platform/messages";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { PointerLoadingIndicator } from "@/components/PointerLoadingIndicator";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import { PairTimeLoss } from "@raceiq/session-analyse/ui";
import { ComparisonSelectors } from "./ComparisonSelectors";
import { SpectateSession, useReplaySceneryPreload } from "@raceiq/lap-replay/ui";
import { CompareFocusHeader } from "./CompareFocusHeader";
import { CompareFocusView } from "./CompareFocusView";
import { CompareOverview } from "./CompareOverview";
import { CompareOverviewDialog } from "./CompareOverviewDialog";
import { CompareOverviewPicker } from "./CompareOverviewPicker";
import { CompareViewHeader } from "./CompareViewHeader";
import { LapProcessingNotice, OpponentComparisonPanel, OpponentState, lapProcessingMessage } from "./OpponentComparisonPanel";
import { useCompareCursor } from "./compare-cursor";
import { type CompareSelection, useCompareSelection, useDependentSelection, useRestoreLinkedSelection, useSelectionInUrl } from "./compare-selection";
import { type SelectionChoices, selectionChoices, useTrackGroups } from "./compare-track-groups";
import { useCompareTrackShape } from "./compare-track-shape";
import { useAiPanelOpen, useCompareBodyView, useCompareMapLayout, useComparisonReplays, useSpectatePanels } from "./compare-view-state";
import { useComparisonZoom } from "./comparison-zoom";
import { useOpponentReference } from "./opponent-reference";

export function ComparisonLoadStatus({ loading, error, hasComparison }: { loading: boolean; error: string | null; hasComparison: boolean }) {
  if (!error && (!loading || hasComparison)) return null;
  return (
    <div className="shrink-0">
      {loading && !hasComparison && <LoadingIndicator label={m.compare_loading()} />}
      {error && <div role="alert" className="text-status-danger text-sm">{error}</div>}
    </div>
  );
}

function ComparisonCursorLoadingIndicator({ loading, position }: { loading: boolean; position: { x: number; y: number } | null }) {
  return <PointerLoadingIndicator loading={loading} position={position} label={m.compare_fetching_higher_fidelity_datapoints()} />;
}

/** The link's search, with the track also read from links that name a track and its layout apart. */
const pageSearch = (search: CompareSearch = {}): CompareSearch => ({ ...search, track: compareTrackFromSearch(search.track, search.layout) });

/** The laps of this game that can be compared. */
function useComparableLaps() {
  const { data: allLaps = [], refetch } = useLaps();
  const laps = useMemo(() => allLaps.filter((l) => l.lapTime > 0 && l.trackId != null && l.carId != null), [allLaps]);
  return { laps, refreshLaps: () => { void refetch(); } };
}

/** Starts loading the scenery of the replay while the laps themselves are still loading. */
function useSpectatePreload(gameId: GameId | null, { upcomingTrack }: CompareSelection, spectateActive: boolean) {
  const sceneryTrack = spectateActive ? upcomingTrack : null;
  useReplaySceneryPreload(gameId, sceneryTrack);
  usePrefetchReplayTrackBoundaries(gameId, sceneryTrack);
}

function usePlayerComparison({ referenceMode, playerLapsReady, comparisonLapAId, comparisonLapBId }: CompareSelection) {
  const query = useLapComparison(comparisonLapAId, comparisonLapBId);
  const comparable = referenceMode === "player" && playerLapsReady;
  const failed = comparable && !!query.error;
  return {
    comparison: comparable && !failed ? query.data : undefined,
    error: failed ? m.compare_load_failed() : null,
    loading: referenceMode === "player" && query.isFetching,
  };
}

type PlayerComparison = ReturnType<typeof usePlayerComparison>;
type OpponentReference = ReturnType<typeof useOpponentReference>;

const hasTwoDifferentLaps = ({ visibleLapAId, visibleLapBId }: CompareSelection) => !!visibleLapAId && !!visibleLapBId && visibleLapAId !== visibleLapBId;

function changeReferenceMode({ setReferenceMode, setOpponentLapId, setOpponentRevision, setOpponentReferenceInvalidated }: CompareSelection, mode: "player" | "opponent") {
  setReferenceMode(mode);
  setOpponentReferenceInvalidated(false);
  if (mode === "player") {
    setOpponentLapId(null);
    setOpponentRevision(null);
  }
}

function LapSelectors({ selection, choices, opponent, offersOpponents }: { selection: CompareSelection; choices: SelectionChoices; opponent: OpponentReference; offersOpponents: boolean }) {
  const { setOpponentLapId, setOpponentRevision, setOpponentReferenceInvalidated } = selection;
  return (
    <ComparisonSelectors
      trackGroups={choices.trackGroups}
      selectedTrack={selection.selectedTrack}
      setSelectedTrack={selection.setSelectedTrack}
      carAId={selection.carAId}
      setCarAId={selection.setCarAId}
      carBId={selection.carBId}
      setCarBId={selection.setCarBId}
      lapAId={selection.visibleLapAId}
      setLapAId={selection.setLapAId}
      lapBId={selection.visibleLapBId}
      setLapBId={selection.setLapBId}
      trackCars={choices.trackCars}
      carNames={choices.carNames}
      carALaps={choices.carALaps}
      carBLaps={choices.carBLaps}
      referenceMode={selection.referenceMode}
      onReferenceModeChange={offersOpponents ? (mode) => changeReferenceMode(selection, mode) : undefined}
      opponentLaps={opponent.readyCatalog?.laps ?? []}
      opponentLapId={selection.opponentLapId}
      onOpponentLapChange={(id) => {
        setOpponentReferenceInvalidated(false);
        setOpponentLapId(id);
        setOpponentRevision(id ? opponent.readyCatalog?.sourceRevision ?? null : null);
      }}
    />
  );
}

function overviewDisabledReason({ referenceMode, selectedTrack, playerLapsReady }: CompareSelection): string | null {
  if (referenceMode === "opponent") return m.compare_page_overview_hint_opponent();
  if (!selectedTrack) return m.compare_page_overview_hint_no_track();
  return playerLapsReady ? null : m.compare_page_overview_hint_not_ready();
}

/** What the overview says while it has no comparison to show. */
function overviewStatus(selection: CompareSelection, { comparison, loading, error }: PlayerComparison): ReactNode {
  const { processingLap, visibleLapAId, visibleLapBId } = selection;
  if (comparison && hasTwoDifferentLaps(selection)) return null;
  if (processingLap) return lapProcessingMessage(processingLap);
  if (loading) return <LoadingIndicator label={m.compare_loading()} />;
  if (error) return error;
  return visibleLapAId != null && visibleLapAId === visibleLapBId ? m.compare_select_different_laps() : m.compare_select_two_laps();
}

function SelectedLapsOverview({ selection, choices, player, replays }: { selection: CompareSelection; choices: SelectionChoices; player: PlayerComparison; replays: { a: LapReplayParts; b: LapReplayParts } }) {
  const { trackCars, carNames, carALaps, carBLaps } = choices;
  return (
    <CompareOverview
      replays={replays}
      comparison={hasTwoDifferentLaps(selection) ? player.comparison : undefined}
      selectionStatus={overviewStatus(selection, player)}
      pickerA={<CompareOverviewPicker side="a" cars={trackCars} carNames={carNames} carId={selection.carAId} lapId={selection.visibleLapAId} laps={carALaps} onCarChange={selection.setCarAId} onLapChange={selection.setLapAId} />}
      pickerB={<CompareOverviewPicker side="b" cars={trackCars} carNames={carNames} carId={selection.carBId} lapId={selection.visibleLapBId} laps={carBLaps} onCarChange={selection.setCarBId} onLapChange={selection.setLapBId} />} />
  );
}

type SessionProps = ComponentProps<typeof SpectateSession>;
/** What a replay needs whichever lap the player's lap is compared with. */
type SharedSessionProps = Pick<SessionProps, "outline" | "trackProjection" | "segments" | "distanceRef" | "onDistanceChange" | "telemetryOpen" | "carPanelOpen" | "onTelemetryOpenChange" | "onCarPanelOpenChange" | "onAiOpenChange">;

function OpponentReferenceView({ selection, opponent, gameId, session, onLapsRefresh }: { selection: CompareSelection; opponent: OpponentReference; gameId: GameId | null; session: SharedSessionProps; onLapsRefresh: () => void }) {
  const { processingLap, opponentLapId, opponentRevision } = selection;
  if (processingLap && processingLap.processing.stage !== "opponent-index") return <LapProcessingNotice lap={processingLap} onRefresh={onLapsRefresh} />;
  return (
    <OpponentComparisonPanel
      catalog={opponent.catalog}
      summary={opponent.summary}
      comparison={opponent.comparison}
      loading={opponent.loading}
      error={opponent.error}
      playerLap={selection.lapA}
      processingLap={processingLap}
      selectionValid={opponent.selectionValid}
      hasSelection={opponentLapId != null || selection.opponentReferenceInvalidated}
      onRefreshStatus={opponent.refreshCatalog}
      onProcessingRefresh={onLapsRefresh}
      replay={gameId && opponent.replayComparison ? <div className="mt-4 flex min-h-[38rem] flex-col" data-opponent-replay>
        <SpectateSession key={`${gameId}:${opponentRevision}:${opponentLapId}`} {...session} gameId={gameId} comparison={opponent.replayComparison}
          active aiOpen={false} panelHeaderTarget={null} onOpponentStatusRefresh={opponent.refreshCatalog} />
      </div> : null}
    />
  );
}

/** The replay of both laps. It stays mounted while another view is open, so playback keeps its place. */
function SpectatePanel({ selection, comparison, gameId, linkedCursor, active, ...session }: { selection: CompareSelection; comparison: ComparisonData | undefined; gameId: GameId | null; linkedCursor: number | undefined } & SharedSessionProps & Pick<SessionProps, "active" | "replays" | "onReplaysNeeded" | "aiOpen" | "panelHeaderTarget" | "chatKeyTerms">) {
  const { linked, visibleLapAId, visibleLapBId } = selection;
  if (!comparison?.traces.distance.length || !gameId || !hasTwoDifferentLaps(selection)) return null;
  const showsLinkedLaps = linked.lapA === visibleLapAId && linked.lapB === visibleLapBId;
  return (
    <div id="compare-body-spectate" role="tabpanel" aria-labelledby="compare-tab-spectate" hidden={!active} className={active ? "flex min-h-[32rem] flex-1 flex-col @5xl/workspace:min-h-0" : "hidden"}>
      <SpectateSession key={`${gameId}:${visibleLapAId}:${visibleLapBId}`} {...session} gameId={gameId} comparison={comparison} active={active} cursor={showsLinkedLaps ? linkedCursor : undefined} />
    </div>
  );
}

function TimeLossPanel({ selection: { lapA, lapB, playerLapsReady }, gameId }: { selection: CompareSelection; gameId: GameId | null }) {
  if (!gameId || !lapA || !lapB || !playerLapsReady || lapA.id === lapB.id) return null;
  return (
    <div id="compare-body-time-loss" role="tabpanel" aria-labelledby="compare-tab-time-loss" className="flex min-h-[38rem] flex-1 flex-col">
      <PairTimeLoss key={`${lapA.id}:${lapB.id}`} gameId={gameId} lap={lapA} reference={lapB} />
    </div>
  );
}

/** Shows `children` once two laps can be compared, and until then what is missing. */
function LapPairView({ selection: { visibleLapAId, visibleLapBId }, comparison, children }: { selection: CompareSelection; comparison: ComparisonData | undefined; children: ReactNode }) {
  if (!visibleLapAId || !visibleLapBId) {
    return <OpponentState tone="info" title={m.compare_page_select_two_laps_title()} className="flex-1 items-center justify-center">{m.compare_select_two_laps()}</OpponentState>;
  }
  if (visibleLapAId === visibleLapBId) {
    return <OpponentState tone="info" title={m.compare_page_select_different_laps_title()} className="flex-1 items-center justify-center">{m.compare_select_different_laps()}</OpponentState>;
  }
  if (!comparison) return null;
  if (!comparison.traces.distance.length) {
    return <div className="flex-1 flex items-center justify-center text-app-text-dim text-sm">{m.compare_telemetry_unavailable()}</div>;
  }
  return children;
}

export function LapComparison({ initialSearch }: { initialSearch?: CompareSearch } = {}) {
  return <LapComparisonInner initialSearch={initialSearch} />;
}

function LapComparisonInner({ initialSearch }: { initialSearch?: CompareSearch }) {
  const search = pageSearch(initialSearch);
  const navigate = useNavigate();
  const units = useUnits();
  const gameId = useGameId();
  const { laps, refreshLaps } = useComparableLaps();
  const bodyView = search.view ?? "spectate";
  const spectateActive = bodyView === "spectate";

  const selection = useCompareSelection(search, laps, gameId);
  useSpectatePreload(gameId, selection, spectateActive);
  const player = usePlayerComparison(selection);
  const { comparison } = player;
  const opponent = useOpponentReference(selection);
  const cursor = useCompareCursor(selection, gameId, comparison, search.cursor);
  const zoom = useComparisonZoom(selection, gameId, comparison);
  const track = useCompareTrackShape(selection.selectedTrack, gameId, comparison);
  useRestoreLinkedSelection(selection);

  const spectatePanels = useSpectatePanels();
  const [spectateControls, setSpectateControls] = useState<HTMLDivElement | null>(null);
  const [aiControls, setAiControls] = useState<HTMLDivElement | null>(null);
  const { compareActive, mountCompare, changeBodyView } = useCompareBodyView(bodyView, navigate, cursor.continueInSpectate);
  const tabTakesFocusRef = useRef(false);
  const openView = (view: CompareBodyView) => {
    tabTakesFocusRef.current = view !== bodyView;
    changeBodyView(view);
  };
  useEffect(() => { tabTakesFocusRef.current = false; }, [bodyView]);
  const viewTabs = { bodyView, onViewChange: openView, takeFocusRef: tabTakesFocusRef };
  const [overviewOpen, setOverviewOpen] = useState(false);
  const { replays, requestReplays } = useComparisonReplays(selection, overviewOpen || compareActive);
  const { aiPanelOpen, toggleAiPanel } = useAiPanelOpen(search.ai === 1);
  const layout = useCompareMapLayout(aiPanelOpen, comparison, mountCompare);

  useSelectionInUrl(selection, navigate, cursor.forget);
  const trackGroups = useTrackGroups(laps, gameId);
  useDependentSelection(selection);
  const choices = selectionChoices(trackGroups, selection);

  const session: SharedSessionProps = {
    ...spectatePanels,
    outline: track.outline,
    trackProjection: track.projection,
    segments: track.segments,
    distanceRef: cursor.spectateDistanceRef,
    onDistanceChange: cursor.receiveSpectateDistance,
    onAiOpenChange: toggleAiPanel,
  };

  const offersOpponents = gameId === "lmu";
  const focusLook = compareActive && selection.referenceMode === "player";
  const overview = (
    <CompareOverviewDialog look={focusLook ? "pill" : "box"} open={overviewOpen} onOpenChange={setOverviewOpen} disabledReason={overviewDisabledReason(selection)}>
      <SelectedLapsOverview selection={selection} choices={choices} player={player} replays={replays} />
    </CompareOverviewDialog>
  );

  return (
    <div data-testid="lap-compare-workspace" className={`flex min-h-full min-w-0 flex-col ${focusLook ? "gap-[14px] p-4 @5xl/workspace:p-7" : "gap-4 p-3 @3xl/workspace:p-4"} @5xl/workspace:h-full @5xl/workspace:min-h-0 @5xl/workspace:overflow-hidden`}>
      <ComparisonCursorLoadingIndicator loading={zoom.refining} position={zoom.pointerPosition} />
      {focusLook
        ? <CompareFocusHeader
          track={{ trackGroups: choices.trackGroups, selectedTrack: selection.selectedTrack, setSelectedTrack: selection.setSelectedTrack }}
          lapA={{ lap: selection.lapA, cars: choices.trackCars, carNames: choices.carNames, carId: selection.carAId, lapId: selection.visibleLapAId, laps: choices.carALaps, onCarChange: selection.setCarAId, onLapChange: selection.setLapAId }}
          lapB={{ lap: selection.lapB, cars: choices.trackCars, carNames: choices.carNames, carId: selection.carBId, lapId: selection.visibleLapBId, laps: choices.carBLaps, onCarChange: selection.setCarBId, onLapChange: selection.setLapBId }}
          reference={offersOpponents ? { referenceMode: selection.referenceMode, onReferenceModeChange: (mode) => changeReferenceMode(selection, mode) } : undefined}
          overview={overview} tabs={viewTabs}
          aiPanelOpen={aiPanelOpen} aiPanelDisabled={!comparison} onAiPanelToggle={toggleAiPanel} aiControlsRef={setAiControls} />
        : <div data-compare-page-header="" className="flex shrink-0 flex-wrap items-end gap-3">
          <div className="min-w-0 max-w-full">
            <LapSelectors selection={selection} choices={choices} opponent={opponent} offersOpponents={offersOpponents} />
          </div>
          {overview}
        </div>}
      {selection.referenceMode === "opponent"
        ? <OpponentReferenceView selection={selection} opponent={opponent} gameId={gameId} session={session} onLapsRefresh={refreshLaps} />
        : <>
          <ComparisonLoadStatus loading={player.loading} error={player.error} hasComparison={comparison != null} />
          {selection.processingLap && <LapProcessingNotice lap={selection.processingLap} onRefresh={refreshLaps} />}
          {!focusLook && <CompareViewHeader {...viewTabs} spectateControlsRef={setSpectateControls} />}
          <SpectatePanel {...session} selection={selection} comparison={comparison} gameId={gameId} linkedCursor={search.cursor} active={spectateActive}
            replays={replays} onReplaysNeeded={requestReplays} aiOpen={aiPanelOpen} panelHeaderTarget={spectateControls} chatKeyTerms={choices.chatKeyTerms} />
          {bodyView === "time-loss" && <TimeLossPanel selection={selection} gameId={gameId} />}
          <LapPairView selection={selection} comparison={comparison}>
            {mountCompare && comparison && <CompareFocusView active={compareActive} gameId={gameId} selection={selection} choices={choices} comparison={comparison}
              track={track} cursor={cursor} zoom={zoom} layout={layout} replays={replays} units={units} aiPanelOpen={aiPanelOpen} aiControls={aiControls} />}
          </LapPairView>
        </>}
    </div>
  );
}
