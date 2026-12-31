import { supportsPositionDependentSceneFeature } from "../lib/wireframe-capabilities";
import { tryGetGame } from "@raceiq/shared/games/registry"
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities"
import { ChevronDownIcon } from "lucide-react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { recordGpuSnapshot } from "@/lib/crash-diagnostics";
import { m } from "@raceiq/client-platform/messages";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SuspensionIdle } from "@raceiq/shared/telemetry/suspension-idle";
import type { TrackMapBoundaries } from "./analyse/track-map/types";
import type { CarModelEnrichment } from "@raceiq/scene-3d/model-types";
import { loadCarModelConfigs } from "@raceiq/client-platform/models/car-models";
import { resolveCarModel } from "@raceiq/client-platform/models/resolve-car-model";
import { useTirePressureOptimal } from "@raceiq/client-platform/hooks/catalog-queries";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { client } from "../lib/rpc";
import { suspensionCornerThresholds } from "@raceiq/scene-3d/suspension";
import { DEFAULT_TOGGLES, VIEW_PRESETS, type ViewPreset, type ViewToggles } from "@raceiq/scene-3d/wireframe-data";
import { useGameId } from "@raceiq/client-platform/stores/game";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { Button } from "@raceiq/client-ui/button";
import { Switch } from "@raceiq/client-ui/switch";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { SceneRuntime, type SceneSource } from "@raceiq/scene-3d/wireframe/SceneRuntime";
import { ToggleButton } from "./wireframe/ToggleButton";
import { calibratedProjection, fixedIRacingBoundaries, resolveScenePoses, type ScenePose, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { Alert, AlertDescription } from "@raceiq/client-ui/alert";

type PlacementSource = ScenePose["source"] | null;
type PositionFeature = Parameters<typeof supportsPositionDependentSceneFeature>[1];
type CarModel = CarModelEnrichment & { hasModel: boolean };
type InputBoundaries = Pick<TrackMapBoundaries, "leftEdge" | "rightEdge" | "raceLine" | "additionalSections"> | null | undefined;
type SetToggles = React.Dispatch<React.SetStateAction<ViewToggles>>;
type SaveStatus = "" | "saving" | "saved";

export const CarWireframe = React.memo(function CarWireframe({
  gameId: gameIdProp,
  frame,
  telemetry,
  cursorIdx,
  trackProjection,
  trackGeometryLoading = false,
  trackGeometryError = false,
  boundaries,
  carId,
  lmuCarClass,
  carModel: carModelProp,
  tempLabel: tempLabelProp,
  showDimensions,
  minimal,
  hideControls,
  autoOrbit,
  toggleOverrides,
  source,
  onRuntime,
  protectedDataEnabled = true,
  decorative = false,
  suspensionIdle,
}: {
  gameId?: GameId;
  lmuCarClass?: string;
  frame: SemanticAnalysisFrame;
  telemetry: SemanticAnalysisFrame[];
  cursorIdx: number;
  trackProjection?: TrackProjection | null;
  trackGeometryLoading?: boolean;
  trackGeometryError?: boolean;
  boundaries?: InputBoundaries;
  carId?: string;
  carModel?: CarModel;
  tempLabel?: string;
  source: SceneSource;
  onRuntime?: (runtime: SceneRuntime | null) => void;
  protectedDataEnabled?: boolean;
  /** Background art: shows no frame rate, and a failed scene leaves an empty box instead of a message. */
  decorative?: boolean;
  suspensionIdle?: SuspensionIdle | null;
  showDimensions?: boolean;
  minimal?: boolean;
  hideControls?: boolean;
  autoOrbit?: boolean;
  toggleOverrides?: Partial<ViewToggles>;
}) {
  const [configsLoaded, setConfigsLoaded] = useState(false);
  useEffect(() => {
    if (!protectedDataEnabled) return;
    loadCarModelConfigs().then(() => setConfigsLoaded(true));
  }, [protectedDataEnabled]);
  const storeGameId = useGameId();
  const gameId = gameIdProp ?? storeGameId;
  if (!gameId) {
    throw new Error("CarWireframe: gameId missing — pass as prop or mount inside a GameProvider");
  }

  const carModel = useMemo(
    () => resolveCarModel(gameId, carId, { lmuCarClass, carModel: carModelProp }),
    // Model config is module state populated by loadCarModelConfigs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [carId, configsLoaded, gameId, lmuCarClass, carModelProp],
  );
  const units = useUnits(gameId, { enabled: protectedDataEnabled });
  const { displaySettings } = useSettings({ enabled: protectedDataEnabled });
  const pressureOptimal = useTirePressureOptimal(gameId, carId, protectedDataEnabled);
  const adapter = tryGetGame(gameId);
  const suspThresholds = useMemo(
    () => suspensionCornerThresholds(suspensionThresholds(adapter), suspensionIdle?.norm),
    [adapter, suspensionIdle],
  );
  const temperatureSemanticId = tireTemperatureId(adapter);
  const tLabel = tempLabelProp ?? units.tempLabel;
  const fmtTemp = useCallback((v: number) => `${units.temp(v).toFixed(0)}${tLabel}`, [units, tLabel]);
  const [editMode, setEditMode] = useState(false);
  const [modelOffsetX, setModelOffsetX] = useState(savedOffsetX(carModel));
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("");
  const [storedToggles, setToggles] = useLocalStorage<ViewToggles>("carwireframe-toggles", {
    ...DEFAULT_TOGGLES,
    dimensions: showDimensions ?? false,
  });
  // Merge defaults so any keys added after the user's localStorage was first
  // written get sensible values instead of undefined.
  const toggles = useMemo<ViewToggles>(() => ({
    ...DEFAULT_TOGGLES,
    ...storedToggles,
    springs: true,
    drivetrain: true,
    ...(hideControls ? { inputs: true } : {}),
    ...toggleOverrides,
  }), [storedToggles, hideControls, toggleOverrides]);
  const [viewPreset, setViewPreset] = useState<ViewPreset>("3/4");

  const sceneProjection = useMemo(() => trackProjection?.calibration ? calibratedProjection(trackProjection) : trackProjection, [trackProjection]);
  const poses = useMemo(() => resolveScenePoses(gameId, telemetry, sceneProjection), [gameId, telemetry, sceneProjection]);
  const measuredPath = useMemo(() => measuredPathOf(poses), [poses]);
  const derivedTrack = isIRacingPlacedBy("lap-fraction", gameId, poses);
  const measuredTrack = isIRacingPlacedBy("measured", gameId, poses);
  const fixedBoundaries = useMemo(() => fixedIRacingBoundaries(trackProjection), [trackProjection]);
  const sceneBoundaries = boundariesInSpace(boundarySpaceOf(measuredTrack, derivedTrack), fixedBoundaries, trackProjection, boundaries);
  const [placementSource, setPlacementSource] = useState<PlacementSource>(null);
  useEffect(() => {
    let animationFrame: number;
    const sync = () => {
      const next = poses[source.cursorRef.current]?.source ?? null;
      setPlacementSource((previous) => previous === next ? previous : next);
      animationFrame = requestAnimationFrame(sync);
    };
    sync();
    return () => cancelAnimationFrame(animationFrame);
  }, [poses, source.cursorRef]);
  const effectiveToggles = drawableToggles(toggles, gameId, placementSource);

  const fpsRef = useRef<HTMLSpanElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<SceneRuntime | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  useEffect(() => {
    if (!canvasHostRef.current) return;
    const runtime = new SceneRuntime(canvasHostRef.current, (error) => setRenderError(error.message), {
      fpsElement: fpsRef.current,
      onGpuSnapshot: recordGpuSnapshot,
    });
    runtimeRef.current = runtime;
    onRuntime?.(runtime);
    void runtime.init();
    return () => {
      runtimeRef.current = null;
      onRuntime?.(null);
      runtime.dispose();
    };
  }, [onRuntime]);
  useEffect(() => {
    runtimeRef.current?.setSource(source);
  }, [source]);
  useEffect(() => {
    runtimeRef.current?.updateConfig({
      gameId, frame, telemetry, cursorIdx, measuredPath, poses, boundaries: sceneBoundaries,
      boundarySpace: boundarySpaceOf(measuredTrack, derivedTrack),
      toggles: effectiveToggles, viewPreset, carModel, modelOffsetX, hideModelWheels: !minimal,
      autoOrbit: !!autoOrbit, fpsCap: displaySettings.renderFpsCap,
      fmtTemp, suspThresholds, pressureOptimal, temperatureThresholds: units.thresholds, temperatureSemanticId,
      temperatureLabels: {
        inner: m.label_inner(), middle: m.label_middle(), outer: m.label_outer(),
        core: m.label_core(), carcass: m.label_carcass(), surface: m.label_surface(),
      },
      wheelLabelMessages: {
        pitTemperature: m.analyse_wheels_pit_temp(), carcass: m.label_carcass(), pitHealth: m.analyse_wheels_pit_health(),
        coldPressure: m.analyse_wheels_cold_pressure(), pressure: m.analyse_wheels_pressure(), brake: m.analyse_wheels_brake(),
        wearRate: m.analyse_wheels_wear_s(), snapshotStale: m.carwire_snapshot_stale(),
      },
    });
  }, [gameId, frame, telemetry, cursorIdx, measuredPath, poses, derivedTrack, measuredTrack, sceneBoundaries, effectiveToggles, viewPreset, carModel, modelOffsetX, minimal, autoOrbit, displaySettings.renderFpsCap, fmtTemp, suspThresholds, pressureOptimal, units.thresholds, temperatureSemanticId]);

  return (
    <div className="w-full h-full relative flex-1">
      <div ref={canvasHostRef} hidden={decorative && renderError !== null} className="w-full h-full" role="img" aria-label={tireTemperatureSummary(frame, temperatureSemanticId, fmtTemp)} />
      {renderError && !decorative && <div role="alert" className="absolute inset-0 flex items-center justify-center bg-app-bg text-status-danger p-4">{renderError}</div>}
      <TrackPlacementNotice
        shown={gameId === "iracing" && toggles.track}
        loading={trackGeometryLoading}
        failed={trackGeometryError}
        placementSource={placementSource}
        hasBoundaries={!!sceneBoundaries}
      />
      {!decorative && <span ref={fpsRef} data-visual-test-hidden className="absolute bottom-1 right-24 text-sm font-mono text-app-text-dim/50 px-1 py-0.5" />}
      {!hideControls && (
        <>
          <ViewControls
            toggles={toggles}
            setToggles={setToggles}
            minimal={minimal}
            isAvailable={(key) => isViewItemAvailable(key, gameId, placementSource, measuredPath, boundaries)}
          />
          <CameraPresets selected={viewPreset} onSelect={setViewPreset} />
          {minimal && (
            <ModelOffsetControls
              carId={carId}
              carModel={carModel}
              editMode={editMode}
              setEditMode={setEditMode}
              modelOffsetX={modelOffsetX}
              setModelOffsetX={setModelOffsetX}
              saveStatus={saveStatus}
              setSaveStatus={setSaveStatus}
            />
          )}
        </>
      )}

      {/* Input bars removed — shown on 2D track map panel + 3D input overlay */}
    </div>
  );
});

function tireTemperatureId(adapter: ReturnType<typeof tryGetGame>) {
  const metric = resolveAnalysisTelemetry(adapter).tireTemperature;
  return metric.source !== "unavailable" && metric.binding?.kind === "value"
    ? metric.binding.semanticId
    : "tire.temperature.surface.representative";
}

function tireTemperatureSummary(frame: SemanticAnalysisFrame, semanticId: string, fmtTemp: (value: number) => string): string {
  const temperatures = ["FL", "FR", "RL", "RR"].map((wheel, index) => {
    const value = (frame.values[semanticId] as number[] | undefined)?.[index];
    return `${wheel} ${value != null && Number.isFinite(value) ? fmtTemp(value) : m.analyse_unavailable()}`;
  });
  return `3D tire temperatures ${temperatures.join(", ")}`;
}

const suspensionThresholds = (adapter: ReturnType<typeof tryGetGame>) => adapter?.suspensionThresholds.values ?? [25, 65, 85];

const hasPoseFrom = (poses: (ScenePose | null)[], source: ScenePose["source"]) => poses.some((pose) => pose?.source === source);

const isIRacingPlacedBy = (source: ScenePose["source"], gameId: GameId, poses: (ScenePose | null)[]) =>
  gameId === "iracing" && hasPoseFrom(poses, source);

function measuredPathOf(poses: (ScenePose | null)[]) {
  if (!hasPoseFrom(poses, "measured")) return null;
  return poses.map((pose) => pose?.source === "measured"
    ? { x: pose.x, z: pose.z, ...(pose.y === undefined ? {} : { y: pose.y }) }
    : { x: Number.NaN, z: Number.NaN });
}

function boundarySpaceOf(measuredTrack: boolean, derivedTrack: boolean): ScenePose["source"] {
  if (measuredTrack) return "measured";
  return derivedTrack ? "lap-fraction" : "native";
}

function boundariesInSpace(space: ScenePose["source"], fixed: ReturnType<typeof fixedIRacingBoundaries>, projection: TrackProjection | null | undefined, native: InputBoundaries) {
  if (space === "native") return native ?? null;
  return space === "lap-fraction" || projection?.calibration ? fixed : null;
}

function isPositionAvailable(feature: PositionFeature, gameId: GameId, placementSource: PlacementSource): boolean {
  if (supportsPositionDependentSceneFeature(gameId, feature)) return true;
  switch (placementSource) {
    case "native": return true;
    case "measured": return feature !== "trails";
    case "lap-fraction": return feature === "track" || feature === "inputs";
    default: return false;
  }
}

function drawableToggles(toggles: ViewToggles, gameId: GameId, placementSource: PlacementSource): ViewToggles {
  return {
    ...toggles,
    track: toggles.track && isPositionAvailable("track", gameId, placementSource),
    racingLine: toggles.racingLine && isPositionAvailable("racingLine", gameId, placementSource),
    trails: toggles.trails && isPositionAvailable("trails", gameId, placementSource),
    inputs: toggles.inputs && isPositionAvailable("inputs", gameId, placementSource),
  };
}

type ViewItemKey = PositionFeature | "grid" | "wheelInfo";
const VIEW_ITEMS: readonly { key: ViewItemKey; label: () => string }[] = [
  { key: "trails", label: m.carwire_trails },
  { key: "inputs", label: m.carwire_inputs },
  { key: "track", label: m.carwire_track },
  { key: "racingLine", label: m.overlay_racing_line },
  { key: "grid", label: m.carwire_grid },
  { key: "wheelInfo", label: m.carwire_tire_info },
];

function isViewItemAvailable(key: ViewItemKey, gameId: GameId, placementSource: PlacementSource, measuredPath: ReturnType<typeof measuredPathOf>, boundaries: InputBoundaries): boolean {
  if (key === "grid" || key === "wheelInfo") return true;
  if (!isPositionAvailable(key, gameId, placementSource)) return false;
  return key !== "racingLine" || hasRacingLine(measuredPath, boundaries);
}

const hasRacingLine = (measuredPath: ReturnType<typeof measuredPathOf>, boundaries: InputBoundaries) =>
  (measuredPath?.length ?? 0) > 1 || (Array.isArray(boundaries?.raceLine) && boundaries.raceLine.length > 1);

function TrackPlacementNotice({ shown, ...placement }: { shown: boolean } & Parameters<typeof trackPlacementMessage>[0]) {
  const message = shown ? trackPlacementMessage(placement) : null;
  if (message === null) return null;
  return (
    <Alert className="absolute bottom-2 right-2 max-w-[60%]" role="status">
      <AlertDescription>
        {message}
      </AlertDescription>
    </Alert>
  );
}

function trackPlacementMessage({ loading, failed, placementSource, hasBoundaries }: { loading: boolean; failed: boolean; placementSource: PlacementSource; hasBoundaries: boolean }): string | null {
  if (loading) return m.replay_track_loading();
  if (failed) return m.replay_track_error();
  if (placementSource === "lap-fraction") return hasBoundaries ? m.replay_track_projected() : m.replay_track_bounds_unavailable();
  if (!placementSource || !hasBoundaries) return m.replay_track_unavailable();
  return placementSource === "measured" ? m.replay_track_measured() : null;
}

interface ToggleControlProps {
  toggles: ViewToggles;
  setToggles: SetToggles;
}

function ViewControls({ toggles, setToggles, minimal, isAvailable }: ToggleControlProps & { minimal: boolean | undefined; isAvailable: (key: ViewItemKey) => boolean }) {
  return (
    <div className="absolute top-2 left-2 flex max-w-[65%] flex-wrap gap-1">
      <ToggleButton
        label={bodyStyleLabel(toggles.solid)}
        active={toggles.solid !== "wire"}
        onClick={() => setToggles((prev) => ({ ...prev, solid: nextBodyStyle(prev.solid) }))}
      />
      {minimal
        ? <DimensionsSwitch toggles={toggles} setToggles={setToggles} />
        : <ViewMenu toggles={toggles} setToggles={setToggles} isAvailable={isAvailable} />}
    </div>
  );
}

function bodyStyleLabel(style: ViewToggles["solid"]): string {
  if (style === "solid") return m.carwire_solid();
  return style === "hidden" ? m.carwire_hidden() : m.carwire_wire();
}

function nextBodyStyle(style: ViewToggles["solid"]): ViewToggles["solid"] {
  if (style === "wire") return "solid";
  return style === "solid" ? "hidden" : "wire";
}

function ViewMenu({ toggles, setToggles, isAvailable }: ToggleControlProps & { isAvailable: (key: ViewItemKey) => boolean }) {
  const items = VIEW_ITEMS.map(({ key, label }) => {
    const available = isAvailable(key);
    return {
      type: "checkbox" as const,
      key,
      label: label(),
      disabled: !available,
      checked: available && toggles[key],
      onCheckedChange: (checked: boolean) => setToggles((previous) => ({ ...previous, [key]: checked })),
    };
  });
  const anyViewToggle = items.some((item) => item.checked);
  return (
    <DropdownMenu
      align="left"
      trigger={
        <Button
          className={`px-2 py-1 text-app-micro uppercase tracking-wider font-semibold rounded border transition-colors ${
            anyViewToggle ? "bg-app-accent/15 border-app-accent/40 text-app-accent" : "bg-app-surface-alt/80 border-app-border-input text-app-text-muted hover:text-app-text"
          }`}
        >
          {m.carwire_view()}
          <ChevronDownIcon data-icon="inline-end" />
        </Button>
      }
      items={items}
    />
  );
}

function DimensionsSwitch({ toggles, setToggles }: ToggleControlProps) {
  return (
    <div className="flex items-center gap-2 rounded border border-app-border-input bg-app-surface-alt/80 px-2 py-1">
      <Switch size="sm" checked={toggles.dimensions} aria-label={m.carwire_dims()} onCheckedChange={(checked) => setToggles((previous) => ({ ...previous, dimensions: checked }))} />
      <span className="text-app-micro font-semibold uppercase tracking-wider text-app-text-muted">{m.carwire_dims()}</span>
    </div>
  );
}

function CameraPresets({ selected, onSelect }: { selected: ViewPreset; onSelect: (preset: ViewPreset) => void }) {
  return (
    <div className="absolute top-2 right-2 flex flex-col gap-2 items-end">
      <div className="flex flex-col gap-1">
        {(Object.keys(VIEW_PRESETS) as ViewPreset[]).map((key) => (
          <ToggleButton key={key} label={key} active={selected === key} onClick={() => onSelect(key)} />
        ))}
      </div>
    </div>
  );
}

interface ModelOffsetProps {
  carId: string | undefined;
  carModel: CarModel;
  editMode: boolean;
  setEditMode: (editing: boolean) => void;
  modelOffsetX: number;
  setModelOffsetX: (offset: number) => void;
  saveStatus: SaveStatus;
  setSaveStatus: (status: SaveStatus) => void;
}

const savedOffsetX = (carModel: CarModel) => carModel.glbOffsetX ?? 0;

function ModelOffsetControls(props: ModelOffsetProps) {
  const { carModel, editMode, setEditMode } = props;
  if (editMode) return <ModelOffsetEditor {...props} />;
  if (!carModel.hasModel) return null;
  return (
    <Button
      onClick={() => setEditMode(true)}
      className="absolute bottom-2 left-2 px-2 py-1 text-app-caption rounded bg-app-surface-alt/80 border border-app-border-input text-app-text-muted hover:text-app-text transition-colors"
    >
      {m.label_edit_model()}
    </Button>
  );
}

function ModelOffsetEditor({ carId, carModel, setEditMode, modelOffsetX, setModelOffsetX, saveStatus, setSaveStatus }: ModelOffsetProps) {
  const save = async () => {
    if (!carId) return;
    setSaveStatus("saving");
    try {
      const res = await client.api["car-model-configs"][":carId"].$put({
        param: { carId: encodeURIComponent(carId) },
        json: { glbOffsetX: modelOffsetX },
      });
      if (res.ok) {
        setSaveStatus("saved");
        setTimeout(() => {
          setSaveStatus("");
          setEditMode(false);
        }, 1000);
      } else {
        setSaveStatus("");
      }
    } catch {
      setSaveStatus("");
    }
  };
  return (
    <div className="absolute bottom-2 left-2 bg-app-bg/90 rounded-lg border border-app-border p-2 text-app-caption font-mono space-y-1.5" style={{ minWidth: 220 }}>
      <div className="flex items-center justify-between">
        <span className="text-app-text-muted uppercase tracking-wider">{m.label_model_offset()}</span>
        <div className="flex gap-1">
          <Button
            onClick={save}
            className={`px-1.5 py-0.5 rounded border transition-colors ${
              saveStatus === "saved" ? "bg-status-success text-app-on-filled border-status-success" : "bg-status-success/80 hover:bg-status-success text-app-on-filled border-status-success/30"
            }`}
          >
            {saveStatus === "saving" ? "..." : saveStatus === "saved" ? m.carwire_saved() : m.carwire_save()}
          </Button>
          <Button
            onClick={() => {
              setEditMode(false);
              setModelOffsetX(savedOffsetX(carModel));
            }}
            className="px-1.5 py-0.5 rounded bg-app-surface-alt border border-app-border-input text-app-text-muted hover:text-app-text transition-colors"
          >
            {m.label_cancel()}
          </Button>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <span className="text-app-text-muted w-8">X</span>
        <input type="range" min={-0.5} max={0.5} step={0.01} value={modelOffsetX} onChange={(e) => setModelOffsetX(parseFloat(e.target.value))} className="flex-1 accent-app-accent" />
        <span className="text-app-text w-14 text-right">{(modelOffsetX * 1000).toFixed(0)}mm</span>
      </div>
    </div>
  );
}
