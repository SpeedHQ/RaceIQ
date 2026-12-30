import { type ReactNode, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AlignedLapTrace } from "@raceiq/analysis-core/racing/laps/alignment/types";
import { useAlignedTelemetry } from "@raceiq/client-platform/hooks/aligned-telemetry";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { Button } from "@raceiq/client-ui/button";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { isReplaySceneryEnabled } from "@raceiq/frontend-pure/replay-scenery";
import { venueSource } from "@raceiq/scene-3d/rendering/venue-source";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { type CoachingModel, type CornerAdvice, cornersSharingHabit } from "../../coaching/coaching-model";
import type { Pt } from "../track-map-geometry";
import type { Insets } from "./coaching-3d/camera-fit";
import { buildCoachTrack, type CoachTrack } from "./coaching-3d/coach-path";
import { CoachingScene } from "./coaching-3d/coaching-scene";
import { PlaybackBar } from "./coaching-3d/PlaybackBar";
import { SceneLabels } from "./coaching-3d/SceneLabels";

const WHOLE_LAP = { step: 1 } as const;
const PANEL_GAP_PX = 14;
const VIEW_SWITCH_PX = 60;

interface Coaching3DSceneProps {
  gameId: GameId;
  trackId: string | undefined;
  carId: string | undefined;
  lapId: number;
  racingLine: Extract<PersonalRacingLine, { status: "ready" }>;
  boundaries: { left: Pt[]; right: Pt[] } | null;
  model: CoachingModel;
  /** Index in the racing line's corner list. */
  selectedCorner: number;
  onSelectCorner: (corner: number) => void;
  /** Back to the 2D map. */
  onExit: () => void;
  habits: ReactNode;
  advice: ReactNode;
}

/** How far the panels reach over the canvas; nothing on narrow pages, where they sit around it. */
function coveredSides(canvas: HTMLElement, { top, right, bottom }: { top: HTMLElement; right: HTMLElement; bottom: HTMLElement }): Insets {
  const area = canvas.getBoundingClientRect();
  const over = (panel: HTMLElement) => {
    const box = panel.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && box.right > area.left && box.left < area.right && box.bottom > area.top && box.top < area.bottom ? box : null;
  };
  const topBox = over(top), rightBox = over(right), bottomBox = over(bottom);
  return {
    left: PANEL_GAP_PX,
    top: topBox ? Math.max(VIEW_SWITCH_PX, topBox.bottom - area.top + PANEL_GAP_PX) : VIEW_SWITCH_PX,
    right: rightBox ? area.right - rightBox.left + PANEL_GAP_PX : PANEL_GAP_PX,
    bottom: bottomBox ? area.bottom - bottomBox.top + PANEL_GAP_PX : PANEL_GAP_PX,
  };
}

/** Keeps the scene on the lap and corner the page shows. */
function useCoachingContent(scene: CoachingScene | null, { track, model, corner, marked }: { track: CoachTrack; model: CoachingModel; corner: CornerAdvice | null; marked: readonly number[] }) {
  useEffect(() => { scene?.show({ track, corners: model.corners, corner, marked }); }, [scene, track, model, corner, marked]);
}

/** Adds the car and, where it can be lined up, the track scenery of the installed game. */
function useInstalledModels(scene: CoachingScene | null, { gameId, trackId, carId, trace, hasHeight }: Pick<Coaching3DSceneProps, "gameId" | "trackId" | "carId"> & { trace: AlignedLapTrace | undefined; hasHeight: boolean }) {
  useEffect(() => { scene?.loadCars(gameId, carId); }, [scene, gameId, carId]);

  useEffect(() => {
    const source = venueSource(gameId, trackId);
    // Scenery stands at its real height, so it cannot be lined up with a lap that has none.
    if (!scene || !source || !trace || !hasHeight || !isReplaySceneryEnabled()) return;
    const drivenLine = Array.from(trace.positionX, (x, i) => ({ x, z: trace.positionZ[i]! })).filter(({ x, z }) => Number.isFinite(x) && Number.isFinite(z));
    return scene.openScenery(source, authenticatedFetch, drivenLine);
  }, [scene, gameId, trackId, trace, hasHeight]);
}

const noUpdates = () => () => {};

/** Coaching on the real road in 3D: where to brake and accelerate, your car against the target, and the cameras to look at both. */
export function Coaching3DScene({ gameId, trackId, carId, lapId, racingLine, boundaries, model, selectedCorner, onSelectCorner, onExit, habits, advice }: Coaching3DSceneProps) {
  const units = useUnits(gameId);
  const canvas = useRef<HTMLCanvasElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<CoachingScene | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const camera = useSyncExternalStore(scene?.subscribe ?? noUpdates, () => scene?.snapshot().camera ?? "corner");

  const lapIds = useMemo(() => [lapId], [lapId]);
  const { data: telemetry, isError } = useAlignedTelemetry(lapIds, WHOLE_LAP);
  const trace = telemetry?.laps.find((lap) => lap.lapId === lapId);
  const { line } = racingLine;
  const track = useMemo(() => buildCoachTrack({ gameId, line, trace, boundaries }), [gameId, line, trace, boundaries]);
  const corner = model.corners.find((candidate) => candidate.corner === selectedCorner) ?? null;
  const marked = useMemo(() => cornersSharingHabit(model, selectedCorner), [model, selectedCorner]);

  useEffect(() => {
    const element = canvas.current;
    if (unavailable || !element) return;
    const created = new CoachingScene(
      element,
      () => coveredSides(element, { top: top.current!, right: right.current!, bottom: bottom.current! }),
      () => setUnavailable(true),
    );
    setScene(created);
    return () => {
      setScene(null);
      created.dispose();
    };
  }, [unavailable]);

  useCoachingContent(scene, { track, model, corner, marked });
  useInstalledModels(scene, { gameId, trackId, carId, trace, hasHeight: track.hasHeight });

  return (
    <section aria-label={m.coaching_3d_scene()} data-testid="coaching-3d-scene" className="relative flex min-h-0 min-w-0 flex-1 flex-col gap-3.5 @4xl/workspace:min-h-[38rem]">
      <div ref={top} className="min-w-0 @4xl/workspace:pointer-events-none @4xl/workspace:absolute @4xl/workspace:top-3.5 @4xl/workspace:right-34 @4xl/workspace:left-3.5 @4xl/workspace:z-10 @4xl/workspace:[&>*]:pointer-events-auto">{habits}</div>
      <div className="relative h-[440px] flex-none overflow-hidden rounded-app-card bg-app-card @4xl/workspace:absolute @4xl/workspace:inset-0 @4xl/workspace:h-auto">
        {unavailable ? (
          <div role="alert" className="grid h-full place-content-center justify-items-center gap-3 p-6 text-center text-app-body text-app-text @4xl/workspace:pr-84">
            <p>{m.coaching_3d_unavailable()}</p>
            <Button variant="app-outline" size="app-lg" onClick={onExit}>{m.coaching_3d_back()}</Button>
          </div>
        ) : (
          <>
            <canvas ref={canvas} role="img" aria-label={m.coaching_3d_canvas()} className="absolute inset-0 h-full w-full cursor-grab touch-none active:cursor-grabbing" />
            {scene && <SceneLabels scene={scene} camera={camera} corners={model.corners} corner={corner} marked={marked} lapLength={line.length} units={units} onSelectCorner={onSelectCorner} />}
          </>
        )}
        <div className="absolute top-3.5 right-3.5">
          <ToggleGroup03 variant="pills" ariaLabel={m.coaching_3d_view()} value="3d" options={[{ value: "2d", label: m.view_2d() }, { value: "3d", label: m.view_3d() }]}
            onValueChange={(value) => { if (value === "2d") onExit(); }} />
        </div>
      </div>
      <div ref={bottom} className="@4xl/workspace:absolute @4xl/workspace:right-3.5 @4xl/workspace:bottom-3.5 @4xl/workspace:left-3.5 @4xl/workspace:z-10">
        {isError && <p role="status" className="mb-2 text-app-detail text-app-text-secondary">{m.coaching_3d_lap_failed()}</p>}
        {scene && <PlaybackBar scene={scene} units={units} />}
      </div>
      <div ref={right} className="min-w-0 @4xl/workspace:absolute @4xl/workspace:top-17 @4xl/workspace:right-3.5 @4xl/workspace:bottom-28 @4xl/workspace:z-10 @4xl/workspace:w-[310px] @4xl/workspace:pointer-events-none @4xl/workspace:[&>*]:pointer-events-auto @4xl/workspace:[&>*]:max-h-full @4xl/workspace:[&>*]:overflow-y-auto">{advice}</div>
    </section>
  );
}
