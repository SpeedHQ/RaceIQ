import type { ComparisonData } from "@raceiq/shared/racing/comparison/types";
import type { GameId } from "@raceiq/shared/games/ids";
import { useLapComparison, useLaps } from "@raceiq/client-platform/hooks/laps";
import { useNavigate } from "@tanstack/react-router";
import { type ComponentProps, type ReactNode, useMemo, useState } from "react";
import { usePrefetchReplayTrackBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { compareTrackFromSearch, type CompareSearch } from "@raceiq/client-platform/routes/game-routes";
import { m } from "@raceiq/client-platform/messages";
import { useGameId } from "@raceiq/client-platform/stores/game";
import { PointerLoadingIndicator } from "@/components/PointerLoadingIndicator";
import { LoadingIndicator } from "@raceiq/client-ui/loading-indicator";
import { ComparisonSelectors, type ReferenceModeToggle } from "./ComparisonSelectors";
import { SpectateSession, useReplaySceneryPreload } from "@raceiq/lap-replay/ui";
import { CompareFocusHeader } from "./CompareFocusHeader";
import type { LapSide } from "./CompareLapPicker";
import { ComparePairViews } from "./ComparePairViews";
import { LapProcessingNotice, OpponentComparisonPanel, OpponentState } from "./OpponentComparisonPanel";
import { useCompareCursor } from "./compare-cursor";
import { type CompareSelection, useCompareSelection, useDependentSelection, useRestoreLinkedSelection, useSelectionInUrl } from "./compare-selection";
import { type SelectionChoices, selectionChoices, useTrackGroups } from "./compare-track-groups";
import { useCompareTrackShape } from "./compare-track-shape";
import { useAiPanelOpen, useChangeBodyView, useCompareMapLayout, useComparisonReplays, useSpectatePanels } from "./compare-view-state";
import { useComparisonZoom } from "./comparison-zoom";
import { useOpponentReference } from "./opponent-reference";
import { CompareStart } from "./start/CompareStart";
import { usePairPicking } from "./start/use-pair-picking";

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
  const { data: allLaps = [], refetch, isPending, isError } = useLaps();
  const laps = useMemo(() => allLaps.filter((l) => l.lapTime > 0 && l.trackId != null && l.carId != null), [allLaps]);
  return { laps, refreshLaps: () => { void refetch(); }, pending: isPending, failed: isError };
}

/** Starts loading the scenery of the replay while the laps themselves are still loading. */
function useSpectatePreload(gameId: GameId | null, { upcomingTrack, referenceMode }: CompareSelection, spectateActive: boolean) {
  const sceneryTrack = spectateActive || referenceMode === "opponent" ? upcomingTrack : null;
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

function lapSide({ trackCars, carNames, carALaps, carBLaps }: SelectionChoices, selection: CompareSelection, side: "a" | "b"): LapSide {
  const shared = { cars: trackCars, carNames };
  return side === "a"
    ? { ...shared, lap: selection.lapA, carId: selection.carAId, lapId: selection.visibleLapAId, laps: carALaps, onCarChange: selection.setCarAId, onLapChange: selection.setLapAId }
    : { ...shared, lap: selection.lapB, carId: selection.carBId, lapId: selection.visibleLapBId, laps: carBLaps, onCarChange: selection.setCarBId, onLapChange: selection.setLapBId };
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
function SpectatePanel({ selection, comparison, gameId, linkedCursor, active, ...session }: { selection: CompareSelection; comparison: ComparisonData | undefined; gameId: GameId | null; linkedCursor: number | undefined } & SharedSessionProps & Pick<SessionProps, "active" | "replays" | "onReplaysNeeded" | "aiOpen" | "panelHeaderTarget" | "chatKeyTerms" | "aiControlsTarget">) {
  const { linked, visibleLapAId, visibleLapBId } = selection;
  if (!comparison?.traces.distance.length || !gameId || !hasTwoDifferentLaps(selection)) return null;
  const showsLinkedLaps = linked.lapA === visibleLapAId && linked.lapB === visibleLapBId;
  return (
    <div id="compare-body-spectate" role="tabpanel" aria-labelledby="compare-tab-spectate" hidden={!active} className={active ? "flex min-h-[32rem] flex-1 flex-col @5xl/workspace:min-h-0" : "hidden"}>
      <SpectateSession key={`${gameId}:${visibleLapAId}:${visibleLapBId}`} {...session} gameId={gameId} comparison={comparison} active={active} cursor={showsLinkedLaps ? linkedCursor : undefined} />
    </div>
  );
}

/** What is missing before two laps can be compared. */
function pairNotice({ visibleLapAId, visibleLapBId }: CompareSelection, comparison: ComparisonData | undefined): ReactNode {
  if (!visibleLapAId || !visibleLapBId) {
    return <OpponentState tone="info" title={m.compare_page_select_two_laps_title()} className="flex-1 items-center justify-center">{m.compare_select_two_laps()}</OpponentState>;
  }
  if (visibleLapAId === visibleLapBId) {
    return <OpponentState tone="info" title={m.compare_page_select_different_laps_title()} className="flex-1 items-center justify-center">{m.compare_select_different_laps()}</OpponentState>;
  }
  if (comparison && !comparison.traces.distance.length) {
    return <div className="flex-1 flex items-center justify-center text-app-text-dim text-sm">{m.compare_telemetry_unavailable()}</div>;
  }
  return null;
}

export function LapComparison({ initialSearch }: { initialSearch?: CompareSearch } = {}) {
  return <LapComparisonInner initialSearch={initialSearch} />;
}

type ReferenceChoice = ComponentProps<typeof ReferenceModeToggle>;

function referenceChoice(gameId: GameId | null, selection: CompareSelection): ReferenceChoice | undefined {
  if (gameId !== "lmu") return undefined;
  return { referenceMode: selection.referenceMode, onReferenceModeChange: (mode) => changeReferenceMode(selection, mode) };
}

function PlayerComparisonStatus({ player, processingLap, onLapsRefresh }: { player: ReturnType<typeof usePlayerComparison>; processingLap: CompareSelection["processingLap"]; onLapsRefresh: () => void }) {
  return (
    <>
      <ComparisonLoadStatus loading={player.loading} error={player.error} hasComparison={player.comparison != null} />
      {processingLap && <LapProcessingNotice lap={processingLap} onRefresh={onLapsRefresh} />}
    </>
  );
}

function SelectionHeader({ slim, picking, selection, choices, opponent, lapA, lapB, reference, tabs, ...ai }: {
  slim: boolean;
  picking: ReturnType<typeof usePairPicking>;
  selection: CompareSelection;
  choices: SelectionChoices;
  opponent: OpponentReference;
  lapA: LapSide;
  lapB: LapSide;
  reference: ReferenceChoice | undefined;
} & Pick<ComponentProps<typeof CompareFocusHeader>, "tabs" | "aiPanelOpen" | "aiPanelDisabled" | "onAiPanelToggle" | "aiControlsRef">) {
  if (!slim) {
    return (
      <div data-compare-page-header="" className="flex shrink-0 flex-wrap items-end gap-3">
        <div className="min-w-0 max-w-full">
          <LapSelectors selection={selection} choices={choices} opponent={opponent} offersOpponents={reference !== undefined} />
        </div>
      </div>
    );
  }
  return (
    <CompareFocusHeader
      {...ai}
      onBack={picking.back}
      track={{ trackGroups: choices.trackGroups, selectedTrack: selection.selectedTrack, setSelectedTrack: picking.changeTrack }}
      laps={tabs.bodyView === "summary" ? undefined : { a: lapA, b: lapB, reference }}
      tabs={tabs}
    />
  );
}

/** The start page, where the driver picks the two laps. */
function PairStart({ gameId, comparable, choices, selection, picking, reference }: {
  gameId: GameId;
  comparable: ReturnType<typeof useComparableLaps>;
  choices: SelectionChoices;
  selection: CompareSelection;
  picking: ReturnType<typeof usePairPicking>;
  reference: ReferenceChoice | undefined;
}) {
  const { laps, refreshLaps, pending, failed } = comparable;
  return (
    <CompareStart gameId={gameId} laps={laps} loading={pending || (laps.length > 0 && choices.trackGroups.length === 0)} failed={failed && laps.length === 0} onRetry={refreshLaps}
      choices={choices} linkedTrack={selection.selectedTrack} pair={{ base: selection.lapA, target: selection.lapB }}
      onTrackChange={picking.changeTrack} onPairChange={picking.changePair} onCompare={picking.open} onOpponents={reference && (() => changeReferenceMode(selection, "opponent"))} />
  );
}

/** Two of the driver's laps in the chosen view, with the replay kept beside the other views. */
function PlayerReferenceView({ player, session, linkedCursor, onReplaysNeeded, onLapsRefresh, ...views }: {
  player: ReturnType<typeof usePlayerComparison>;
  session: SharedSessionProps;
  linkedCursor: number | undefined;
  onReplaysNeeded: SessionProps["onReplaysNeeded"];
  onLapsRefresh: () => void;
} & Omit<ComponentProps<typeof ComparePairViews>, "comparison">) {
  const { bodyView, gameId, choices, aiPanelOpen, aiControls } = views;
  const { selection, replays } = views.focus;
  const { notice } = views.summary;
  const { comparison } = player;
  const spectateActive = bodyView === "spectate";
  const [spectateControls, setSpectateControls] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <PlayerComparisonStatus player={player} processingLap={selection.processingLap} onLapsRefresh={onLapsRefresh} />
      {spectateActive && <div ref={setSpectateControls} className="flex min-w-0 shrink-0 justify-end empty:hidden" />}
      <SpectatePanel {...session} selection={selection} comparison={comparison} gameId={gameId} linkedCursor={linkedCursor} active={spectateActive}
        replays={replays} onReplaysNeeded={onReplaysNeeded} aiOpen={aiPanelOpen} panelHeaderTarget={spectateControls} chatKeyTerms={choices.chatKeyTerms} aiControlsTarget={spectateActive ? aiControls : null} />
      {bodyView !== "summary" && notice}
      <ComparePairViews {...views} comparison={notice ? undefined : comparison} />
    </>
  );
}

function LapComparisonInner({ initialSearch }: { initialSearch?: CompareSearch }) {
  const search = pageSearch(initialSearch);
  const navigate = useNavigate();
  const units = useUnits();
  const gameId = useGameId();
  const comparable = useComparableLaps();
  const { laps, refreshLaps } = comparable;
  const bodyView = search.view ?? "summary";

  const selection = useCompareSelection(search, laps, gameId);
  const picking = usePairPicking(search, selection, gameId);
  useSpectatePreload(gameId, selection, bodyView === "spectate");
  const player = usePlayerComparison(selection);
  const { comparison } = player;
  const opponent = useOpponentReference(selection);
  const cursor = useCompareCursor(selection, gameId, comparison, search.cursor);
  const zoom = useComparisonZoom(selection, gameId, comparison);
  const track = useCompareTrackShape(selection.selectedTrack, gameId, comparison);
  useRestoreLinkedSelection(selection);

  const spectatePanels = useSpectatePanels();
  const [aiControls, setAiControls] = useState<HTMLDivElement | null>(null);
  const changeBodyView = useChangeBodyView(navigate, cursor.continueInSpectate);
  const viewTabs = { bodyView, onViewChange: changeBodyView };
  const { replays, requestReplays } = useComparisonReplays(selection, !picking.picking && (bodyView === "summary" || bodyView === "compare"));
  const { aiPanelOpen, toggleAiPanel } = useAiPanelOpen(search.ai === 1);
  const layout = useCompareMapLayout(aiPanelOpen, comparison, bodyView);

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

  const reference = referenceChoice(gameId, selection);
  const slimLook = selection.referenceMode === "player";
  const lapA = lapSide(choices, selection, "a");
  const lapB = lapSide(choices, selection, "b");
  const notice = pairNotice(selection, comparison);

  if (picking.picking && gameId) {
    return <PairStart gameId={gameId} comparable={comparable} choices={choices} selection={selection} picking={picking} reference={reference} />;
  }
  return (
    <div data-testid="lap-compare-workspace" className={`flex min-h-full min-w-0 flex-col ${slimLook ? "gap-[14px] p-4 @5xl/workspace:p-7" : "gap-4 p-3 @3xl/workspace:p-4"} @5xl/workspace:h-full @5xl/workspace:min-h-0 @5xl/workspace:overflow-hidden`}>
      <ComparisonCursorLoadingIndicator loading={zoom.refining} position={zoom.pointerPosition} />
      <SelectionHeader slim={slimLook} picking={picking} selection={selection} choices={choices} opponent={opponent} lapA={lapA} lapB={lapB} reference={reference} tabs={viewTabs}
        aiPanelOpen={aiPanelOpen} aiPanelDisabled={!comparison} onAiPanelToggle={toggleAiPanel} aiControlsRef={setAiControls} />
      {selection.referenceMode === "opponent"
        ? <OpponentReferenceView selection={selection} opponent={opponent} gameId={gameId} session={session} onLapsRefresh={refreshLaps} />
        : <PlayerReferenceView player={player} session={session} linkedCursor={search.cursor} onReplaysNeeded={requestReplays} onLapsRefresh={refreshLaps}
          bodyView={bodyView} gameId={gameId} choices={choices}
          summary={{ lapA, lapB, reference, notice, onOpenTimeLoss: () => changeBodyView("time-loss") }}
          focus={{ selection, track, cursor, zoom, layout, replays, units }} aiPanelOpen={aiPanelOpen} aiControls={aiControls} />}
    </div>
  );
}
