import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { CornerTarget, LapCornerComparison, LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLapRacingLines, usePersonalRacingLine } from "@raceiq/client-platform/hooks/racing-line";
import { useTrackBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { RACING_LINE_GAMES } from "../contracts/racing-line";
import { CoachingStatus } from "./coaching/CoachingStatus";
import { buildCoachingModel, type CoachingModel, cornersSharingHabit } from "./coaching/coaching-model";
import { CornerAdviceCard, CornerSteps } from "./coaching/CornerAdviceCard";
import { HabitCards, HabitPills } from "./coaching/HabitCards";
import { alignedLapSamples } from "./review/track-focus/aligned-lap-samples";
import { Coaching3DScene } from "./review/track-focus/Coaching3DScene";
import { CoachingTraceChart } from "./review/track-focus/CoachingTraceChart";
import { CoachingTrackMap } from "./review/track-focus/CoachingTrackMap";
import { extractEdges } from "./review/track-map-geometry";
import type { LapReview } from "./useLapReview";

export const supportsCoaching = (gameId: GameId) => (RACING_LINE_GAMES as readonly string[]).includes(gameId);

const PAGE_CLASS = "flex min-w-0 flex-col gap-3.5 px-4 pt-3.5 pb-4 @4xl/workspace:h-full @4xl/workspace:min-h-[44rem] @4xl/workspace:px-7 @4xl/workspace:pb-5";

export function CoachingView({ review, focusLap }: { review: LapReview; focusLap: LapMeta }) {
  const personal = usePersonalRacingLine(review.gameId, focusLap.trackId, focusLap.carId);
  return (
    <div data-testid="coaching-view" className={PAGE_CLASS}>
      {personal.data?.status === "ready"
        ? <ReadyCoaching key={focusLap.id} review={review} focusLap={focusLap} racingLine={personal.data} />
        : <CoachingStatus data={personal.data} isError={personal.isError} />}
    </div>
  );
}

interface ReadyCoachingProps { review: LapReview; focusLap: LapMeta; racingLine: Extract<PersonalRacingLine, { status: "ready" }> }

const cornersOf = (comparison: LapRacingLineComparison | undefined): LapCornerComparison[] | null => (comparison?.status === "ready" ? comparison.corners : null);

/** The chosen lap against the suggested line, and the last two laps to compare it with. */
function useCoachedLap({ review, focusLap, racingLine }: ReadyCoachingProps) {
  const { displayedLaps, gameId } = review;
  const { line, corners } = racingLine;
  const lastLaps = useMemo(() => displayedLaps.toSorted((a, b) => a.lapNumber - b.lapNumber).slice(-2), [displayedLaps]);
  const lapIds = useMemo(() => [...new Set([focusLap.id, ...lastLaps.map(({ id }) => id)])], [focusLap.id, lastLaps]);
  const comparisons = useLapRacingLines(gameId, lapIds, racingLine.basis.lapSetHash);
  const coached = comparisons[0]!;
  const lapCorners = cornersOf(coached.data);
  const model = useMemo(() => buildCoachingModel(corners, lapCorners, line.length), [corners, lapCorners, line.length]);
  const lapsAt = (target: CornerTarget) => lastLaps.map(({ id, lapNumber }) => ({
    id, lapNumber, coached: id === focusLap.id,
    corner: cornersOf(comparisons[lapIds.indexOf(id)]?.data)?.find(({ index }) => index === target.index),
  }));
  return { coached, lapCorners, model, lapsAt };
}

/** What the lap recorded: for the map and for the traces below it. */
function useLapTelemetry({ aligned, gameId }: LapReview, focusLap: LapMeta) {
  const telemetry = useMemo(() => alignedLapSamples(aligned.data, focusLap.id, gameId, focusLap.trackId), [aligned.data, focusLap.id, gameId, focusLap.trackId]);
  const trace = aligned.data?.laps.find(({ lapId }) => lapId === focusLap.id);
  return { telemetry, trace };
}

/** The picked corner; until one is picked, the most costly one. */
function useCornerSelection(model: CoachingModel) {
  const [pickedCorner, setPickedCorner] = useState<number | null>(null);
  const selectedCorner = pickedCorner ?? model.habits[0]?.corners[0] ?? 0;
  const advice = model.corners[selectedCorner];
  return { selection: { model, selectedCorner, onSelectCorner: setPickedCorner }, advice, marked: advice ? cornersSharingHabit(model, selectedCorner) : [] };
}

/** The 2D or 3D view. Coming back from 3D puts the focus on the view switch again. */
function useMapView() {
  const [view, setView] = useState<"2d" | "3d">("2d");
  const viewSwitchRef = useRef<HTMLDivElement>(null);
  const returnsFrom3D = useRef(false);
  useEffect(() => {
    if (view !== "2d" || !returnsFrom3D.current) return;
    returnsFrom3D.current = false;
    viewSwitchRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
  }, [view]);
  const exit3D = () => {
    returnsFrom3D.current = true;
    setView("2d");
  };
  return { view, setView, exit3D, viewSwitchRef };
}

function ReadyCoaching({ review, focusLap, racingLine }: ReadyCoachingProps) {
  const { gameId, aligned } = review;
  const { line, corners } = racingLine;
  const units = useUnits(gameId);
  const [cursorFrac, setCursorFrac] = useState<number | null>(null);
  const { view, setView, exit3D, viewSwitchRef } = useMapView();
  const { coached, lapCorners, model, lapsAt } = useCoachedLap({ review, focusLap, racingLine });
  const { selection, advice, marked } = useCornerSelection(model);
  const { selectedCorner, onSelectCorner } = selection;
  const target = corners[selectedCorner];

  const { data: bounds } = useTrackBoundaries(focusLap.trackId, gameId);
  const edges = useMemo(() => extractEdges(bounds), [bounds]);
  const { telemetry, trace } = useLapTelemetry(review, focusLap);

  if (view === "3d" && advice) {
    return (
      <Coaching3DScene
        gameId={gameId} trackId={focusLap.trackId} carId={focusLap.carId} lapId={focusLap.id}
        racingLine={racingLine} boundaries={edges} {...selection}
        onExit={exit3D}
        habits={<HabitPills {...selection} />}
        advice={<div className="rounded-app-card bg-app-card px-5 py-4.5"><CornerSteps advice={advice} lapLength={line.length} units={units} /></div>}
      />
    );
  }

  return (
    <>
      {lapCorners ? <HabitCards {...selection} units={units} /> : <CoachingStatus data={coached.data} isError={coached.isError} />}
      <div className="grid min-w-0 grid-cols-1 gap-3.5 @4xl/workspace:min-h-0 @4xl/workspace:flex-1 @4xl/workspace:grid-rows-[minmax(0,1fr)] @4xl/workspace:grid-cols-[minmax(0,1fr)_300px] @6xl/workspace:grid-cols-[minmax(0,1fr)_380px]">
        <div className="flex min-w-0 flex-col gap-3.5 @4xl/workspace:min-h-0">
          <CoachingTrackMap
            gameId={gameId} trackId={focusLap.trackId} racingLine={racingLine} edges={edges} telemetry={telemetry} {...selection} cursorFrac={cursorFrac} units={units}
            viewSwitch={advice && (
              <div ref={viewSwitchRef}>
                <ToggleGroup03 variant="pills" ariaLabel={m.coaching_3d_view()} value="2d" onValueChange={(value) => { if (value === "3d") setView("3d"); }}
                  options={[{ value: "2d", label: m.view_2d() }, { value: "3d", label: m.view_3d() }]} />
              </div>
            )}
          />
          {trace && <CoachingTraceChart line={line} primary={trace} units={units} corners={corners} selectedCorner={selectedCorner} marked={marked} onSelectCorner={onSelectCorner} cursorFrac={cursorFrac} onCursorFrac={setCursorFrac} />}
          {aligned.isLoading && <div aria-hidden="true" className="h-[150px] shrink-0 rounded-app-card bg-app-card motion-safe:animate-pulse" />}
        </div>
        {advice && target && (
          <CornerAdviceCard advice={advice} target={target} lapLength={line.length} units={units} laps={lapsAt(target)} />
        )}
      </div>
    </>
  );
}
