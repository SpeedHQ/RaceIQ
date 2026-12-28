import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Navigation, Footprints, CarFront, Route, Spline, Sparkles, Map, Info, Mountain, Grid3x3, X } from "lucide-react";
import type { SpectateController, ReplaySession } from "@raceiq/lap-replay-contracts";
import type { TrackMapBoundaries } from "../contracts/host"
import { useTirePressureOptimal } from "@raceiq/client-platform/hooks/catalog-queries";
import { useLapRacingLine, usePersonalRacingLine } from "@raceiq/client-platform/hooks/racing-line";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useTrackBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import { isLapComplete, lapFrameCount, recordedLapClock } from "./spectate-frames";
import { SpectateSceneWorker } from "./SpectateSceneWorker";
import { RACING_LINE_GAMES, type LapRacingLineComparison, type PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { PersonalLineScene } from "./spectate-scene-worker-protocol";
import { personalLineMarkers } from "./racing-line/personal-line-markers";
import type { CarModelMode, EvoSceneState, TireTrailMode } from "./SpectateSceneRuntime";
import { FOCUS_ZOOM_SNAP_ZONE_END } from "./spectate-focus-lanes";
import type { SpectateFocus } from "./spectate-focus";
import { readToolbarToggle } from "./spectate-preferences";
import { useSceneMode } from "./useSceneMode";
import { fixedIRacingBoundaries, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { SpectateLineScore } from "./SpectateLineScore";
import type { RaceLineSpread } from "./spectate-line-spread";
import { replaySceneryStyleSetting } from "./replay-scenery-source";
import { replayScenerySetting } from "@raceiq/frontend-pure/replay-scenery";
import { VENUE_STYLES, type VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";
import { cancelReplaySceneryPreload } from "./useReplaySceneryPreload";
import type { FieldWindow } from "./replay-field";
import type { ReplayFieldStore } from "./replay-field-store";

const CAR_MODEL_MODES: readonly CarModelMode[] = ["solid", "hidden", "wire"];
const TIRE_TRAIL_MODES: readonly TireTrailMode[] = ["off", "short", "full"];
type RacingLineMode = "off" | "track" | "generated" | "personal";
const RACING_LINE_MODES: readonly RacingLineMode[] = ["off", "track", "generated", "personal"];
const sceneGameLabels = { "ac-evo": "AC EVO", "f1-2025": "F1 25", "fm-2023": "Forza Motorsport", lmu: "Le Mans Ultimate" } as const;

function personalLineStatus(line: PersonalRacingLine | undefined): string {
  if (!line || line.status === "computing") return m.racing_line_status_computing();
  if (line.status === "ready") return m.racing_line_overlay_label();
  if (line.status === "insufficient-data") return line.reason === "too-few-laps" ? m.racing_line_status_too_few_laps() : m.racing_line_status_insufficient_data();
  if (line.reason === "unsupported-game") return m.racing_line_status_unsupported_game();
  return line.reason === "no-track-boundaries" ? m.racing_line_status_no_track_boundaries() : m.racing_line_status_coordinate_mismatch();
}

type ToolbarTooltipProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  tooltip: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
};
function ToolbarTooltip({ tooltip, side = "right", children, ...buttonProps }: ToolbarTooltipProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <Tooltip
      open={open}
      onOpenChange={(next, details) => {
        // Toggling a scene mode moves focus away from the button; keep the label up while the pointer is still on it.
        if (!next && details.reason === "trigger-focus" && button.current?.matches(":hover")) return;
        setOpen(next);
      }}
    >
      <TooltipTrigger closeOnClick={false} render={<button ref={button} {...buttonProps} />}>{children}</TooltipTrigger>
      <TooltipContent role="tooltip" side={side}>{tooltip}</TooltipContent>
    </Tooltip>
  );
}
export interface SpectateSceneProps {
  pair: ReplaySession;
  controller: SpectateController;
  outline: readonly { x: number; z: number }[] | null;
  overview: ReactNode;
  focus: SpectateFocus;
  /** Inputs focus: lifted pedal lines over walls instead of one flat input-coloured line. */
  inputWall: boolean;
  trackBoundaries?: TrackMapBoundaries | null;
  trackProjection?: TrackProjection | null;
  onSceneSettled?: () => void;
  /** Bumped when the driver opens the Racing line dock page: switch the scene to the driver's personal line. */
  personalLineRequest?: number;
  fieldStore?: ReplayFieldStore | null;
}

function useToolbarToggle(key: string, defaultValue: boolean) {
  const [value, setValue] = useState(() => readToolbarToggle(key, defaultValue));
  useEffect(() => {
    try {
      localStorage.setItem(key, String(value));
    } catch {
      /* Keep toggles usable when storage is unavailable. */
    }
  }, [key, value]);
  return [value, setValue] as const;
}

/** Canvas owner for one recorded replay, optionally paired for comparison. */
export function SpectateScene({ pair, controller, outline, trackProjection, trackBoundaries: projectionBoundaries, overview, focus, inputWall, onSceneSettled, fieldStore, personalLineRequest = 0 }: SpectateSceneProps) { const { displaySettings } = useSettings();
const lapA = pair.comparison.lapA;
const trackId = lapA.trackId;
// Free-roam runs share their map's track id; the boundary is the run's route.
const routeId = "freeRoamRun" in lapA ? lapA.freeRoamRun?.routeId : undefined;
const fetchedBoundaries = useTrackBoundaries(trackId, pair.gameId, routeId).data as TrackMapBoundaries | undefined;
const hasMeasuredGPS = useMemo(() => pair.a.samples.some((sample) => sample.scenePose?.source === "measured")
  || !!pair.b?.samples.some((sample) => sample.scenePose?.source === "measured"), [pair.a, pair.b]);
const boundaries = useMemo(() => pair.gameId === "iracing"
  ? fixedIRacingBoundaries(trackProjection, hasMeasuredGPS)
  : projectionBoundaries ?? fetchedBoundaries, [pair.gameId, trackProjection, hasMeasuredGPS, projectionBoundaries, fetchedBoundaries]);
const lineBoundaries = pair.gameId === "iracing" ? undefined : projectionBoundaries ?? fetchedBoundaries;
const generatedRaceLine = lineBoundaries?.raceLineSource === "game" && (lineBoundaries.generatedRaceLine?.length ?? 0) > 1 ? lineBoundaries.generatedRaceLine : null;
const generatedLineChoice = generatedRaceLine !== null;
const opponentReplay = pair.b === null && "kind" in pair.comparison.lapA && pair.comparison.lapA.kind === "opponent";
const [storedLineMode, setLineMode] = useSceneMode<RacingLineMode>(opponentReplay ? "spectate-opponent-racing-line-mode" : "spectate-racing-line-mode", opponentReplay ? "track" : "off", RACING_LINE_MODES);
const personalLap = !pair.b && !("kind" in pair.comparison.lapA) && (RACING_LINE_GAMES as readonly string[]).includes(pair.gameId) ? pair.comparison.lapA : null;
useEffect(() => {
  if (personalLineRequest > 0 && personalLap) setLineMode("personal");
  // Only a new page selection switches the line; a later lap keeps the driver's choice.
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [personalLineRequest]);
const availableLineModes = RACING_LINE_MODES.filter((mode) => mode === "generated" ? generatedLineChoice : mode === "personal" ? personalLap !== null : true);
const lineMode = availableLineModes.includes(storedLineMode) ? storedLineMode : storedLineMode === "generated" ? "track" : "off";
const racingLine = lineMode === "track" || lineMode === "generated";
const generatedLineOn = lineMode === "generated";
const sceneBoundaries = useMemo(() => generatedLineOn && boundaries ? { ...boundaries, raceLine: generatedRaceLine } : boundaries, [generatedLineOn, boundaries, generatedRaceLine]);
const positionLock = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot().positionLock, () => controller.getSnapshot().positionLock);
const canLock = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot().canLock, () => controller.getSnapshot().canLock);
const host = useRef<HTMLDivElement>(null);
const runtime = useRef<SpectateSceneWorker | null>(null);
const sceneSettled = useRef(onSceneSettled);
sceneSettled.current = onSceneSettled;
const zoomIndicator = useRef<HTMLDivElement>(null);
const [ready, setReady] = useState(false);
const sceneGame = Object.hasOwn(sceneGameLabels, pair.gameId) ? sceneGameLabels[pair.gameId as keyof typeof sceneGameLabels] : null;
const [evoSceneEnabled, setEvoSceneEnabled] = useToolbarToggle(replayScenerySetting, false);
const [evoSceneState, setEvoSceneState] = useState<EvoSceneState>("loading");
const showEvoScene = sceneGame !== null && evoSceneEnabled;
const [sceneryStyle, setSceneryStyle] = useSceneMode<VenueStyle>(replaySceneryStyleSetting, "textured", VENUE_STYLES);
const evoSceneMessage = !showEvoScene ? null :
  evoSceneState === "loading" ? m.spectate_track_scene_loading({ game: sceneGame }) :
  evoSceneState === "not-found" ? m.spectate_track_scene_not_found({ game: sceneGame }) :
  evoSceneState === "unavailable" ? m.spectate_track_scene_unavailable({ game: sceneGame }) :
  evoSceneState === "error" ? m.spectate_track_scene_error({ game: sceneGame }) : null;
const [directionLock, setDirectionLock] = useToolbarToggle("spectate-direction-lock", false);
const [tireTrailMode, setTireTrailMode] = useSceneMode<TireTrailMode>("spectate-tire-trail-mode", "off", TIRE_TRAIL_MODES, () => {
  if (localStorage.getItem("spectate-full-tire-trails") === "true") return "full";
  if (localStorage.getItem("spectate-tire-trails") === "true") return "short";
});
const tireTrailLabel = tireTrailMode === "full" ? m.spectate_full_tire_trails()
  : tireTrailMode === "short" ? m.spectate_tire_trails() : `${m.spectate_tire_trails()} · ${m.common_off()}`;
const [tireInfo, setTireInfo] = useToolbarToggle("spectate-tire-info", false);
const units = useUnits(pair.gameId);
const locale = getLocale();
const pressureA = useTirePressureOptimal(pair.gameId, pair.comparison.lapA.carId, tireInfo);
const pressureB = useTirePressureOptimal(pair.gameId, pair.comparison.lapB?.carId, tireInfo && !!pair.b);
const personalQuery = usePersonalRacingLine(pair.gameId, personalLap?.trackId, personalLap?.carId);
const lapLineQuery = useLapRacingLine(pair.gameId, personalLap?.id, personalQuery.data?.status === "ready" ? personalQuery.data.basis.lapSetHash : undefined);
const personalReady = personalQuery.data?.status === "ready";
const personalLineOn = lineMode === "personal" && personalReady;
const personalStatus = personalLineStatus(personalQuery.data);
const lineModeLabel = lineMode === "off" ? m.racing_line_off()
  : lineMode === "track" ? m.overlay_racing_line()
  : lineMode === "generated" ? m.generated_racing_line_label()
  : personalReady ? m.racing_line_overlay_label() : `${m.racing_line_overlay_label()}: ${personalStatus}`;
const personalScene = useMemo<PersonalLineScene | null>(() => {
  const data = personalQuery.data;
  if (!personalLineOn || data?.status !== "ready") return null;
  const lapLine: LapRacingLineComparison | undefined = lapLineQuery.data;
  const ready = lapLine?.status === "ready" ? lapLine : null;
  return {
    line: data.line,
    markers: personalLineMarkers(data.corners, ready?.corners ?? [], units, locale),
    excursions: ready ? ready.excursions.filter((excursion) => excursion.maxWheelsOut >= 2) : [],
  };
}, [personalLineOn, personalQuery.data, lapLineQuery.data, units, locale]);
const [positionLockPreferred, setPositionLockPreferred] = useToolbarToggle("spectate-position-lock", true);
const [overviewVisible, setOverviewVisible] = useToolbarToggle("spectate-track-overview", true);
const [carModelMode, setCarModelMode] = useSceneMode<CarModelMode>("spectate-car-model-mode", "solid", CAR_MODEL_MODES);
const [trackRacingLine, setTrackRacingLine] = useState<{ available: boolean; spread: RaceLineSpread | null } | null>(null);
const [error, setError] = useState<string | null>(null);
const [sideAState, setSideAState] = useState("loading");
const [sideBState, setSideBState] = useState("loading");
const [workerRevision, setWorkerRevision] = useState(0);
// Starting the renderer blocks the page, so the timeline and panels are drawn first.
const [painted, setPainted] = useState(false);
useEffect(() => {
  let timer: number | undefined;
  const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => setPainted(true)); });
  return () => {
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}, []);
const key = painted ? `${pair.gameId}:${pair.comparison.lapA.id}:${pair.comparison.lapB?.id ?? "single"}:${workerRevision}` : null;
const lapComplete = isLapComplete(pair.a);
const retry = () => {
  if (!runtime.current?.retry()) setWorkerRevision(revision => revision + 1);
};
useEffect(() => {
  setReady(false);
  setError(null);
  setSideAState("loading");
  setSideBState("loading");
  setEvoSceneState("loading");
  setTrackRacingLine(null);
  if (zoomIndicator.current) zoomIndicator.current.style.display = "none";
  const node = host.current;
  if (!node || key === null) return;
  let mounted = true;
  const current = new SpectateSceneWorker(node, pair, trackProjection ?? null, controller, {
    ready(value, canvas) {
      if (mounted) {
        setReady(value);
        if (value) sceneSettled.current?.();
        setSideAState(canvas.dataset.sideAState ?? "loading");
        setSideBState(canvas.dataset.sideBState ?? "loading");
      }
    },
    error(message, canvas) {
      if (mounted) {
        setError(message || null);
        if (message) sceneSettled.current?.();
        setSideAState(canvas.dataset.sideAState ?? "unavailable");
        setSideBState(canvas.dataset.sideBState ?? "unavailable");
      }
    },
    zoom(position, available) {
      const indicator = zoomIndicator.current;
      if (!indicator) return;
      indicator.dataset.zoomPosition = String(position);
      indicator.style.display = available ? "block" : "none";
      indicator.style.setProperty("--zoom-position", `${position * 100}%`);
    },
    racingLine(available, spread) {
      if (mounted) setTrackRacingLine({ available, spread });
    },
  }, new URLSearchParams(location.search).get("forceWebGL") === "true", displaySettings.renderFpsCap);
  runtime.current = current;
  return () => {
    mounted = false;
    runtime.current = null;
    current.dispose();
  };
}, [key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  const current = runtime.current;
  // Scenery keeps the ground under the driven path, which is only known once the whole lap is loaded.
  if (!showEvoScene || !ready || !lapComplete || current?.canvas.dataset.sceneRendered !== "true") return;
  return current.startEvoScene(trackId, sceneryStyle, setEvoSceneState);
}, [showEvoScene, sceneryStyle, ready, lapComplete, trackId, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.updateTelemetry(pair, trackProjection ?? null);
}, [pair, trackProjection]);
useEffect(() => {
  if (!fieldStore) return;
  let sent: readonly FieldWindow[] | null = null;
  const send = () => {
    const windows = fieldStore.getWindows();
    if (windows === sent) return;
    sent = windows;
    runtime.current?.setField({ lapCount: fieldStore.lapIds.length, windows });
  };
  send();
  const unsubscribe = fieldStore.subscribe(send);
  return () => {
    unsubscribe();
    runtime.current?.setField(null);
  };
}, [fieldStore, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setFocus(focus.mode);
}, [focus.mode, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setOutline(pair.gameId === "iracing" ? null : outline, sceneBoundaries ?? null);
}, [pair.gameId, outline, sceneBoundaries, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setDirectionLock(directionLock);
}, [directionLock, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setCarModelMode(carModelMode);
}, [carModelMode, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setTireTrailMode(tireTrailMode);
}, [tireTrailMode, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setTireInfo(tireInfo, {
    temperatureLabel: units.tempLabel,
    temperatureUnit: units.temperatureUnit,
    temperatureLabels: {
      inner: m.label_inner(), middle: m.label_middle(), outer: m.label_outer(),
      core: m.label_core(), carcass: m.label_carcass(), surface: m.label_surface(),
    },
    pitTemperatureLabel: m.analyse_wheels_pit_temp(), carcassLabel: m.label_carcass(),
    pitHealthLabel: m.analyse_wheels_pit_health(), coldPressureLabel: m.analyse_wheels_cold_pressure(),
    pressureLabel: m.analyse_wheels_pressure(), brakeLabel: m.analyse_wheels_brake(),
    wearRateLabel: m.analyse_wheels_wear_s(), snapshotStaleLabel: m.carwire_snapshot_stale(),
    pressureOptimal: [pressureA, pressureB],
  });
}, [tireInfo, units.tempLabel, units.temperatureUnit, pressureA, pressureB, locale, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setRacingLine(racingLine);
}, [racingLine, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setPersonalLine(personalLineOn);
  runtime.current?.setPersonalLineScene(personalScene);
}, [personalScene, personalLineOn, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  runtime.current?.setInputWall(inputWall);
}, [inputWall, key, controller, displaySettings.renderFpsCap]);
useEffect(() => {
  controller.setPositionLock(pair.b !== null && positionLockPreferred);
}, [controller, canLock, positionLockPreferred, pair.b]);
useEffect(() => {
  const target = window as Window & {
    __recording?: boolean;
    __setFrame?: (index: number) => Promise<void>;
    __totalFrames?: number;
    __frameTimes?: number[];
    __captureSceneBitmap?: () => Promise<ImageBitmap>;
  };
  if (!target.__recording || pair.b || key === null || !lapComplete) return;
  target.__totalFrames = lapFrameCount(pair.a);
  target.__frameTimes = recordedLapClock(pair.a);
  target.__setFrame = (index) => {
    const current = runtime.current;
    return current ? current.requestFrame(index) : Promise.reject(new Error("Replay scene unavailable"));
  };
  target.__captureSceneBitmap = () => runtime.current
    ? runtime.current.captureBitmap()
    : Promise.reject(new Error("Replay scene unavailable"));
  return () => {
    delete target.__setFrame;
    delete target.__totalFrames;
    delete target.__frameTimes;
    delete target.__captureSceneBitmap;
  };
}, [pair, key, lapComplete]);
return (
  <div
    className="absolute inset-0 min-h-0 w-full overflow-hidden bg-app-bg"
    data-replay-scene={pair.b === null ? "" : undefined}
    data-spectate-scene=""
    data-scene-ready={ready ? "true" : "false"}
    data-scene-error={error ?? ""}
    data-side-a-state={sideAState}
    data-evo-scene-state={sceneGame ? (showEvoScene ? evoSceneState : "off") : undefined}
    data-personal-line-points={personalScene?.line.points.length ?? 0}
    data-personal-line-brake-markers={personalScene?.markers.filter((marker) => marker.kind === "brake").length ?? 0}
    data-personal-line-throttle-markers={personalScene?.markers.filter((marker) => marker.kind === "throttle").length ?? 0}
    data-excursion-segments={personalScene?.excursions.length ?? 0}
    data-side-b-state={pair.b ? sideBState : undefined}
  >
    {sceneGame && (
      <div role="status" data-evo-scene-status="" className="pointer-events-none absolute bottom-3 left-16 right-3 z-40 flex sm:right-auto">
        {evoSceneMessage && (
          <span className="max-w-sm rounded-sm border border-app-border bg-app-surface/90 p-2 text-app-label text-app-text-secondary">
            {evoSceneMessage}
          </span>
        )}
      </div>
    )}
    <div ref={host} className="absolute inset-0" />
    {pair.gameId === "iracing" && (
      <div
        data-iracing-geometry-provenance=""
        role="note"
        title={trackProjection?.calibration
          ? m.spectate_view_reference_lap_residual({ lap: trackProjection.calibration.referenceLapId, residual: trackProjection.calibration.meanErrorM.toFixed(1) })
          : hasMeasuredGPS ? m.spectate_view_calibration_unavailable() : m.spectate_view_uncalibrated_frame()}
        className="absolute right-3 top-3 z-20 max-w-[min(20rem,calc(100%-5rem))] rounded-sm border border-app-border bg-app-surface/90 px-2 py-1 text-app-label text-app-text-secondary"
      >
        {hasMeasuredGPS ? m.replay_track_measured() : trackProjection ? m.replay_track_projected() : m.replay_track_unavailable()}{!trackProjection?.calibration && hasMeasuredGPS ? ` · ${m.spectate_geometry_unavailable()}` : ""}
      </div>
    )}
    <div
      ref={zoomIndicator}
      data-spectate-zoom-indicator=""
      data-snap-zone-end={FOCUS_ZOOM_SNAP_ZONE_END}
      aria-hidden="true"
      className="absolute left-14 top-1/2 z-30 -translate-y-1/2 rounded-sm border border-app-border bg-app-surface/90 p-2 max-sm:left-16 max-sm:top-[8.6rem]"
      style={{ display: "none" }}
    >
      <div className="relative h-24 w-1.5 rounded bg-app-border">
        <div
          className="absolute inset-x-0 top-0 rounded bg-app-accent/35"
          style={{ height: `${FOCUS_ZOOM_SNAP_ZONE_END * 100}%` }}
        />
        <div className="absolute left-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-app-bg bg-app-text" style={{ top: "var(--zoom-position)" }} />
      </div>
    </div>
    {!pair.b && ready && lapComplete && trackRacingLine?.spread && <SpectateLineScore raceLine={trackRacingLine.spread} pair={pair} controller={controller} />}
    {overviewVisible && <div className="contents max-sm:absolute max-sm:bottom-3 max-sm:left-3 max-sm:right-3 max-sm:z-20 max-sm:block max-sm:max-w-[360px]">{overview}
      <button type="button" aria-label={`${m.common_close()} ${m.spectate_overview()}`} onClick={() => setOverviewVisible(false)}
        className="absolute right-2 top-2 z-[60] flex size-11 items-center justify-center rounded-sm text-app-text focus-visible:outline-2 focus-visible:outline-app-accent sm:hidden">
        <X size={18} aria-hidden="true" />
      </button>
    </div>}
      <TooltipProvider delay={0}>
        <div role="toolbar" aria-label={pair.b ? m.spectate_direction_lock() : m.overlay_follow()} aria-orientation="vertical" className="absolute left-3 top-3 z-30 flex flex-col rounded-sm border border-app-border bg-app-surface/90 p-0 sm:top-1/2 sm:-translate-y-1/2">
          <ToolbarTooltip
            type="button"
            role="switch"
            aria-checked={overviewVisible}
            aria-label={m.spectate_overview()}
            tooltip={m.spectate_overview()}
            onClick={() => setOverviewVisible((shown) => !shown)}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${overviewVisible ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            <Map size={16} aria-hidden="true" />
          </ToolbarTooltip>
          {sceneGame && <ToolbarTooltip
            type="button"
            role="switch"
            data-replay-scenery-toggle=""
            data-replay-native-space=""
            aria-checked={evoSceneEnabled}
            aria-label={m.spectate_track_scene({ game: sceneGame })}
            tooltip={m.spectate_track_scene({ game: sceneGame })}
            onClick={() => {
              if (!evoSceneEnabled) setEvoSceneState("loading");
              else cancelReplaySceneryPreload(authenticatedFetch, pair.gameId, trackId);
              setEvoSceneEnabled(!evoSceneEnabled);
            }}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${evoSceneEnabled ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            <Mountain size={16} aria-hidden="true" />
          </ToolbarTooltip>}
          {sceneGame && evoSceneEnabled && <ToolbarTooltip
            type="button"
            role="switch"
            data-replay-scenery-style={sceneryStyle}
            aria-checked={sceneryStyle === "wireframe"}
            aria-label={m.spectate_track_scene_wireframe({ game: sceneGame })}
            tooltip={m.spectate_track_scene_wireframe({ game: sceneGame })}
            onClick={() => {
              setEvoSceneState("loading");
              setSceneryStyle(style => style === "wireframe" ? "textured" : "wireframe");
            }}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${sceneryStyle === "wireframe" ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            <Grid3x3 size={16} aria-hidden="true" />
          </ToolbarTooltip>}
          <ToolbarTooltip
            type="button"
            data-spectate-car-model-toggle=""
            data-car-model-mode={carModelMode}
            aria-label={carModelMode === "solid" ? m.carwire_solid() : carModelMode === "wire" ? m.carwire_wire() : m.carwire_hidden()}
            aria-pressed={carModelMode !== "hidden"}
            tooltip={carModelMode === "solid" ? m.carwire_solid() : carModelMode === "wire" ? m.carwire_wire() : m.carwire_hidden()}
            onClick={() => setCarModelMode((mode) => mode === "wire" ? "solid" : mode === "solid" ? "hidden" : "wire")}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${carModelMode !== "hidden" ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            <CarFront size={16} aria-hidden="true" />
          </ToolbarTooltip>
          <ToolbarTooltip
            type="button"
            role="switch"
            data-tire-info-toggle=""
            aria-checked={tireInfo}
            aria-label={m.carwire_tire_info()}
            tooltip={m.carwire_tire_info()}
            onClick={() => setTireInfo((shown) => !shown)}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${tireInfo ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            <Info size={16} aria-hidden="true" />
          </ToolbarTooltip>
          <ToolbarTooltip
            type="button"
            role="switch"
            aria-checked={directionLock}
            aria-label={pair.b ? m.spectate_direction_lock() : m.overlay_follow()}
            tooltip={pair.b ? m.spectate_direction_lock() : m.overlay_follow()}
            onClick={() => setDirectionLock((locked) => !locked)}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${directionLock ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            <Navigation size={16} className="-rotate-45" aria-hidden="true" />
          </ToolbarTooltip>
          <ToolbarTooltip
            type="button"
            data-tire-trail-mode={tireTrailMode}
            aria-label={tireTrailLabel}
            tooltip={tireTrailLabel}
            onClick={() => setTireTrailMode((mode) => mode === "off" ? "short" : mode === "short" ? "full" : "off")}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${tireTrailMode !== "off" ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            {tireTrailMode === "full" ? (
              <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 1.5v2M12 20.5v2" />
                <path d="M10 13.5c0-1.5-1-2.6-1-4.3a3 3 0 0 1 6 0c0 1.7-.5 2.8-1 4.3zM10 16.5h4a2 2 0 0 1-4 0Z" />
              </svg>
            ) : <Footprints size={16} aria-hidden="true" />}
          </ToolbarTooltip>
          <ToolbarTooltip
            type="button"
            data-racing-line-mode={lineMode}
            aria-pressed={lineMode !== "off"}
            aria-label={lineModeLabel}
            tooltip={lineModeLabel}
            onClick={() => setLineMode(availableLineModes[(availableLineModes.indexOf(lineMode) + 1) % availableLineModes.length]!)}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent sm:size-7 ${lineMode !== "off" ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            {lineMode === "generated" ? <Sparkles size={16} aria-hidden="true" />
              : lineMode === "personal" ? <Spline size={16} aria-hidden="true" />
              : <Route size={16} className={lineMode === "track" && !trackRacingLine?.available ? "opacity-40" : undefined} aria-hidden="true" />}
          </ToolbarTooltip>
          {pair.b && <ToolbarTooltip
            type="button"
            role="switch"
            aria-checked={positionLock}
            disabled={!canLock}
            aria-label={m.spectate_position_lock()}
            tooltip={canLock ? m.spectate_position_lock() : m.spectate_position_lock_unavailable()}
            onClick={() => setPositionLockPreferred((locked) => !locked)}
            className={`flex size-11 items-center justify-center border p-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-app-accent disabled:cursor-not-allowed disabled:opacity-50 sm:size-7 ${positionLock ? "border-app-accent bg-app-accent/10 text-app-accent" : "border-transparent text-app-text-secondary hover:text-app-accent"}`}
          >
            <span className="flex items-center gap-0.5" aria-hidden="true">
              <CarFront size={10} />
              <CarFront size={10} />
            </span>
          </ToolbarTooltip>}
        </div>
      </TooltipProvider>
    {error && (
      <div role="alert" className="absolute inset-x-4 top-4 z-10 flex items-center justify-between gap-3 border border-app-border bg-app-surface p-3 text-app-body text-app-text">
        <span>
          {m.spectate_scene_error({
            detail: error === "scene.model-unavailable" ? m.spectate_model_unavailable() : error === "scene.pose-unavailable" ? m.spectate_pose_unavailable() : m.spectate_renderer_unavailable(),
          })}
        </span>
        <button type="button" className="rounded-sm border border-app-border-input px-3 py-1 text-app-label text-app-text-secondary hover:text-app-accent" onClick={retry}>
          {m.spectate_retry()}
        </button>
      </div>
    )}
    {!error && ready && [sideAState, ...(pair.b ? [sideBState] : [])].some((state) => state.endsWith("unavailable")) && (
      <div role={pair.b ? "status" : "alert"} className="absolute right-3 top-3 z-10 max-w-[16rem] rounded-sm border border-app-border bg-app-surface/90 p-2 text-app-label text-status-unavailable">
        {[sideAState, ...(pair.b ? [sideBState] : [])].map((state, index) =>
          state.endsWith("unavailable") ? (
            <p key={index}>
              {pair.b ? `${index === 0 ? "A" : "B"}: ` : ""}{state === "model-unavailable" ? m.spectate_model_unavailable() : m.spectate_pose_unavailable()}
            </p>
          ) : null,
        )}
        <button type="button" className="mt-1 text-app-accent" onClick={retry}>
          {m.spectate_retry()}
        </button>
      </div>
    )}
    {!ready && !error && (
      <div role="status" className="absolute inset-x-4 top-4 z-10 border border-app-border bg-app-surface p-3 text-app-label text-app-text-secondary">
        {m.spectate_scene_loading()}
      </div>
    )}
  </div>
); }
