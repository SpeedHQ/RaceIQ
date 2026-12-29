import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type Ref, type RefObject } from "react";
import { X } from "lucide-react";
import type { SpectateController, ReplaySession, SpectateLap } from "@raceiq/lap-replay-contracts";
import type { TrackMapBoundaries } from "../contracts/host"
import { useTirePressureOptimal } from "@raceiq/client-platform/hooks/catalog-queries";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useTrackBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { m } from "@raceiq/client-platform/messages";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { getLocale } from "@raceiq/client-platform/runtime";
import { isLapComplete, lapFrameCount, recordedLapClock } from "./spectate-frames";
import { SpectateSceneWorker } from "./SpectateSceneWorker";
import type { PersonalLineScene } from "./spectate-scene-worker-protocol";
import type { CarModelMode, EvoSceneState, TireTrailMode } from "./SpectateSceneRuntime";
import { MissingCars, SceneNotes, SceneNotice, SceneryStatus, TrackProvenance } from "./SpectateSceneNotices";
import { CAR_MODEL_MODES, SpectateSceneToolbar, TIRE_TRAIL_MODES } from "./SpectateSceneToolbar";
import { FOCUS_ZOOM_SNAP_ZONE_END } from "./spectate-focus-lanes";
import type { SpectateFocus } from "./spectate-focus";
import { readToolbarToggle } from "./spectate-preferences";
import { useSceneMode } from "./useSceneMode";
import { usePersonalLine, useRacingLineMode } from "./useSceneRacingLine";
import { fixedIRacingBoundaries, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { SpectateLineScore } from "./SpectateLineScore";
import type { RaceLineSpread } from "./spectate-line-spread";
import { replaySceneryStyleSetting } from "./replay-scenery-source";
import { replayScenerySetting } from "@raceiq/frontend-pure/replay-scenery";
import { VENUE_STYLES, type VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";
import { cancelReplaySceneryPreload } from "./useReplaySceneryPreload";
import type { FieldWindow } from "./replay-field";
import type { ReplayFieldStore } from "./replay-field-store";

const sceneGameLabels = { "ac-evo": "AC EVO", "f1-2025": "F1 25", "fm-2023": "Forza Motorsport", lmu: "Le Mans Ultimate" } as const;
function sceneGameLabel(gameId: string): string | null {
  return Object.hasOwn(sceneGameLabels, gameId) ? sceneGameLabels[gameId as keyof typeof sceneGameLabels] : null;
}

interface SpectateSceneProps {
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

/** The track edges to draw, and those a racing line may follow. */
function useSceneBoundaries({ pair, trackProjection, trackBoundaries: projectionBoundaries }: Pick<SpectateSceneProps, "pair" | "trackProjection" | "trackBoundaries">) {
  const { lapA } = pair.comparison;
  // Free-roam runs share their map's track id; the boundary is the run's route.
  const routeId = "freeRoamRun" in lapA ? lapA.freeRoamRun?.routeId : undefined;
  const fetchedBoundaries = useTrackBoundaries(lapA.trackId, pair.gameId, routeId).data as TrackMapBoundaries | undefined;
  const hasMeasuredGPS = useMemo(() => pair.a.samples.some((sample) => sample.scenePose?.source === "measured")
    || !!pair.b?.samples.some((sample) => sample.scenePose?.source === "measured"), [pair.a, pair.b]);
  const boundaries = useMemo(() => pair.gameId === "iracing"
    ? fixedIRacingBoundaries(trackProjection, hasMeasuredGPS)
    : projectionBoundaries ?? fetchedBoundaries, [pair.gameId, trackProjection, hasMeasuredGPS, projectionBoundaries, fetchedBoundaries]);
  const lineBoundaries = pair.gameId === "iracing" ? undefined : projectionBoundaries ?? fetchedBoundaries;
  return { hasMeasuredGPS, boundaries, lineBoundaries };
}

/** The track scenery the driver asked for, in the games that have it; `game` is null in the others. */
function useTrackScenery(gameId: ReplaySession["gameId"], trackId: ReplaySession["comparison"]["lapA"]["trackId"]) {
  const game = sceneGameLabel(gameId);
  const [enabled, setEnabled] = useToolbarToggle(replayScenerySetting, false);
  const [state, setState] = useState<EvoSceneState>("loading");
  const [style, setStyle] = useSceneMode<VenueStyle>(replaySceneryStyleSetting, "textured", VENUE_STYLES);
  const onToggle = () => {
    if (!enabled) setState("loading");
    else cancelReplaySceneryPreload(authenticatedFetch, gameId, trackId);
    setEnabled(!enabled);
  };
  const onStyleToggle = () => {
    setState("loading");
    setStyle(current => current === "wireframe" ? "textured" : "wireframe");
  };
  return {
    show: game !== null && enabled, state: enabled ? state : "off" as const, setState, style,
    control: game === null ? null : { game, enabled, style, onToggle, onStyleToggle },
  };
}

/** Starting the renderer blocks the page, so the timeline and panels are drawn first. */
function useFirstPaint(): boolean {
  const [painted, setPainted] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    const frame = requestAnimationFrame(() => { timer = window.setTimeout(() => setPainted(true)); });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, []);
  return painted;
}

type RecorderWindow = Window & {
  __recording?: boolean;
  __setFrame?: (index: number) => Promise<void>;
  __totalFrames?: number;
  __frameTimes?: number[];
  __captureSceneBitmap?: () => Promise<ImageBitmap>;
};

/** Lets the video recorder step this lap frame by frame; returns the function that takes the calls away again. */
function connectRecorder(target: RecorderWindow, lap: SpectateLap, runtime: RefObject<SpectateSceneWorker | null>) {
  target.__totalFrames = lapFrameCount(lap);
  target.__frameTimes = recordedLapClock(lap);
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
}

function personalLineData(scene: PersonalLineScene | null) {
  const markers = (kind: PersonalLineScene["markers"][number]["kind"]) => scene?.markers.filter((marker) => marker.kind === kind).length ?? 0;
  return {
    "data-personal-line-points": scene?.line.points.length ?? 0,
    "data-personal-line-brake-markers": markers("brake"),
    "data-personal-line-throttle-markers": markers("throttle"),
    "data-excursion-segments": scene?.excursions.length ?? 0,
  };
}

/** The scene's zoom callback moves and shows this through `ref`, outside React. */
function ZoomIndicator({ ref }: { ref: Ref<HTMLDivElement> }) {
  return (
    <div
      ref={ref}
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
  );
}

function OverviewPanel({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  return (
    <div className="contents max-sm:absolute max-sm:bottom-3 max-sm:left-3 max-sm:right-3 max-sm:z-20 max-sm:block max-sm:max-w-[360px]">{children}
      <button type="button" aria-label={`${m.common_close()} ${m.spectate_overview()}`} onClick={onClose}
        className="absolute right-2 top-2 z-[60] flex size-11 items-center justify-center rounded-sm text-app-text focus-visible:outline-2 focus-visible:outline-app-accent sm:hidden">
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}

/** Replays with the same key share one renderer; another key starts a new one. */
function rendererKey({ gameId, comparison: { lapA, lapB } }: ReplaySession, revision: number): string {
  return `${gameId}:${lapA.id}:${lapB?.id ?? "single"}:${revision}`;
}

/** Canvas owner for one recorded replay, optionally paired for comparison. */
export function SpectateScene({ pair, controller, outline, trackProjection, trackBoundaries, overview, focus, inputWall, onSceneSettled, fieldStore, personalLineRequest = 0 }: SpectateSceneProps) {
  const { displaySettings } = useSettings();
  const { lapA, lapB } = pair.comparison;
  const trackId = lapA.trackId;
  const compare = pair.b !== null;
  const { hasMeasuredGPS, boundaries, lineBoundaries } = useSceneBoundaries({ pair, trackProjection, trackBoundaries });
  const { generatedRaceLine, personalLap, lineModes, lineMode, setLineMode } = useRacingLineMode(pair, lineBoundaries, personalLineRequest);
  const generatedLineOn = lineMode === "generated";
  const racingLine = lineMode === "track" || generatedLineOn;
  const sceneBoundaries = useMemo(() => generatedLineOn && boundaries ? { ...boundaries, raceLine: generatedRaceLine } : boundaries, [generatedLineOn, boundaries, generatedRaceLine]);
  const positionLock = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot().positionLock, () => controller.getSnapshot().positionLock);
  const canLock = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot().canLock, () => controller.getSnapshot().canLock);
  const host = useRef<HTMLDivElement>(null);
  const runtime = useRef<SpectateSceneWorker | null>(null);
  const sceneSettled = useRef(onSceneSettled);
  sceneSettled.current = onSceneSettled;
  const zoomIndicator = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const { show: showEvoScene, state: evoSceneState, setState: setEvoSceneState, style: sceneryStyle, control: scenery } = useTrackScenery(pair.gameId, trackId);
  const [directionLock, setDirectionLock] = useToolbarToggle("spectate-direction-lock", false);
  const [tireTrailMode, setTireTrailMode] = useSceneMode<TireTrailMode>("spectate-tire-trail-mode", "off", TIRE_TRAIL_MODES, () => {
    if (localStorage.getItem("spectate-full-tire-trails") === "true") return "full";
    if (localStorage.getItem("spectate-tire-trails") === "true") return "short";
  });
  const [tireInfo, setTireInfo] = useToolbarToggle("spectate-tire-info", false);
  const units = useUnits(pair.gameId);
  const locale = getLocale();
  const pressureA = useTirePressureOptimal(pair.gameId, lapA.carId, tireInfo);
  const pressureB = useTirePressureOptimal(pair.gameId, lapB?.carId, tireInfo && compare);
  const { personalLineOn, personalScene, lineLabel } = usePersonalLine(pair, personalLap, lineMode, units, locale);
  const [positionLockPreferred, setPositionLockPreferred] = useToolbarToggle("spectate-position-lock", true);
  const [overviewVisible, setOverviewVisible] = useToolbarToggle("spectate-track-overview", true);
  const [carModelMode, setCarModelMode] = useSceneMode<CarModelMode>("spectate-car-model-mode", "solid", CAR_MODEL_MODES);
  const [trackRacingLine, setTrackRacingLine] = useState<{ available: boolean; spread: RaceLineSpread | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sideAState, setSideAState] = useState("loading");
  const [sideBState, setSideBState] = useState("loading");
  const [workerRevision, setWorkerRevision] = useState(0);
  const painted = useFirstPaint();
  const key = painted ? rendererKey(pair, workerRevision) : null;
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
    const target = window as RecorderWindow;
    if (!target.__recording || pair.b || key === null || !lapComplete) return;
    return connectRecorder(target, pair.a, runtime);
  }, [pair, key, lapComplete]);
  const carStates = compare ? [sideAState, sideBState] : [sideAState];
  const lineSpread = !compare && ready && lapComplete ? trackRacingLine?.spread : null;
  return (
    <div
      className="absolute inset-0 min-h-0 w-full overflow-hidden bg-app-bg"
      data-replay-scene={compare ? undefined : ""}
      data-spectate-scene=""
      data-scene-ready={ready ? "true" : "false"}
      data-scene-error={error ?? ""}
      data-side-a-state={sideAState}
      data-evo-scene-state={scenery ? evoSceneState : undefined}
      {...personalLineData(personalScene)}
      data-side-b-state={carStates[1]}
    >
      {scenery && <SceneryStatus game={scenery.game} state={evoSceneState} />}
      <div ref={host} className="absolute inset-0" />
      <SceneNotes besideOverview={overviewVisible}>
        {pair.gameId === "iracing" && <TrackProvenance projection={trackProjection} measured={hasMeasuredGPS} />}
        {ready && !error && <MissingCars carStates={carStates} onRetry={retry} />}
      </SceneNotes>
      <ZoomIndicator ref={zoomIndicator} />
      {lineSpread && <SpectateLineScore raceLine={lineSpread} pair={pair} controller={controller} />}
      {overviewVisible && <OverviewPanel onClose={() => setOverviewVisible(false)}>{overview}</OverviewPanel>}
      <SpectateSceneToolbar
        overviewVisible={overviewVisible} setOverviewVisible={setOverviewVisible}
        scenery={scenery}
        carModelMode={carModelMode} setCarModelMode={setCarModelMode}
        tireInfo={tireInfo} setTireInfo={setTireInfo}
        directionLock={directionLock} setDirectionLock={setDirectionLock}
        tireTrailMode={tireTrailMode} setTireTrailMode={setTireTrailMode}
        racingLine={{ mode: lineMode, modes: lineModes, label: lineLabel, onTrack: !!trackRacingLine?.available, onChange: setLineMode }}
        positionLock={compare ? { locked: positionLock, available: canLock, setPreferred: setPositionLockPreferred } : null}
      />
      <SceneNotice error={error} ready={ready} onRetry={retry} />
    </div>
  );
}
