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
import { calibratedProjection, fixedIRacingBoundaries, resolveScenePoses, type TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";
import { Alert, AlertDescription } from "@raceiq/client-ui/alert";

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
  boundaries?: Pick<TrackMapBoundaries, "leftEdge" | "rightEdge" | "raceLine" | "additionalSections"> | null;
  carId?: string;
  carModel?: CarModelEnrichment & { hasModel: boolean };
  tempLabel?: string;
  source: SceneSource;
  onRuntime?: (runtime: SceneRuntime | null) => void;
  protectedDataEnabled?: boolean;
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
    () => suspensionCornerThresholds(adapter?.suspensionThresholds.values ?? [25, 65, 85], suspensionIdle?.norm),
    [adapter, suspensionIdle],
  );
  const temperatureMetric = resolveAnalysisTelemetry(adapter).tireTemperature;
  const temperatureSemanticId = temperatureMetric.source !== "unavailable" && temperatureMetric.binding?.kind === "value"
    ? temperatureMetric.binding.semanticId
    : "tire.temperature.surface.representative";
  const tLabel = tempLabelProp ?? units.tempLabel;
  const fmtTemp = useCallback((v: number) => `${units.temp(v).toFixed(0)}${tLabel}`, [units, tLabel]);
  const [editMode, setEditMode] = useState(false);
  const [modelOffsetX, setModelOffsetX] = useState(carModel.glbOffsetX ?? 0);
  const [saveStatus, setSaveStatus] = useState<"" | "saving" | "saved">("");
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
  const measuredPath = useMemo(() => poses.some((pose) => pose?.source === "measured")
    ? poses.map((pose) => pose?.source === "measured" ? { x: pose.x, z: pose.z, ...(pose.y === undefined ? {} : { y: pose.y }) } : { x: Number.NaN, z: Number.NaN })
    : null, [poses]);
  const derivedTrack = gameId === "iracing" && poses.some((pose) => pose?.source === "lap-fraction");
  const measuredTrack = gameId === "iracing" && poses.some((pose) => pose?.source === "measured");
  const fixedBoundaries = useMemo(() => fixedIRacingBoundaries(trackProjection), [trackProjection]);
  const sceneBoundaries = measuredTrack
    ? trackProjection?.calibration ? fixedBoundaries : null
    : derivedTrack ? fixedBoundaries : boundaries ?? null;
  const [placementSource, setPlacementSource] = useState<"native" | "lap-fraction" | "measured" | null>(null);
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
  const positionAvailable = (feature: "track" | "racingLine" | "trails" | "inputs") =>
    supportsPositionDependentSceneFeature(gameId, feature)
    || (placementSource !== null && (feature === "track" || feature === "inputs" || (feature === "racingLine" && placementSource === "measured") || placementSource === "native"));
  const effectiveToggles = {
    ...toggles,
    track: toggles.track && positionAvailable("track"),
    racingLine: toggles.racingLine && positionAvailable("racingLine"),
    trails: toggles.trails && positionAvailable("trails"),
    inputs: toggles.inputs && positionAvailable("inputs"),
  };
  const viewToggleItems = [
    { key: "trails" as const, label: m.carwire_trails(), available: positionAvailable("trails") },
    { key: "inputs" as const, label: m.carwire_inputs(), available: positionAvailable("inputs") },
    { key: "track" as const, label: m.carwire_track(), available: positionAvailable("track") },
    { key: "racingLine" as const, label: m.overlay_racing_line(), available: positionAvailable("racingLine") && ((measuredPath?.length ?? 0) > 1 || (Array.isArray(boundaries?.raceLine) && boundaries.raceLine.length > 1)) },
    { key: "grid" as const, label: m.carwire_grid(), available: true },
    { key: "wheelInfo" as const, label: m.carwire_tire_info(), available: true },
  ]
    .map((item) => ({
      type: "checkbox" as const,
      key: item.key,
      label: item.label,
      disabled: !item.available,
      checked: item.available && toggles[item.key],
      onCheckedChange: (checked: boolean) => setToggles((previous) => ({ ...previous, [item.key]: checked })),
    }));
  const anyViewToggle = viewToggleItems.some((item) => item.checked);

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
      boundarySpace: measuredTrack ? "measured" : derivedTrack ? "lap-fraction" : "native",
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
      <div ref={canvasHostRef} className="w-full h-full" role="img" aria-label={`3D tire temperatures ${["FL", "FR", "RL", "RR"].map((wheel, index) => {
        const value = (frame.values[temperatureSemanticId] as number[] | undefined)?.[index];
        return `${wheel} ${value != null && Number.isFinite(value) ? fmtTemp(value) : m.analyse_unavailable()}`;
      }).join(", ")}`} />
      {renderError && <div role="alert" className="absolute inset-0 flex items-center justify-center bg-app-bg text-status-danger p-4">{renderError}</div>}
      {gameId === "iracing" && toggles.track && (trackGeometryLoading || trackGeometryError || !placementSource || !sceneBoundaries || placementSource === "lap-fraction" || placementSource === "measured") && (
        <Alert className="absolute bottom-2 right-2 max-w-[60%]" role="status">
          <AlertDescription>
            {trackGeometryLoading ? m.replay_track_loading() : trackGeometryError ? m.replay_track_error() : placementSource === "measured" ? sceneBoundaries ? m.replay_track_measured() : m.replay_track_unavailable() : placementSource === "lap-fraction" ? sceneBoundaries ? m.replay_track_projected() : m.replay_track_bounds_unavailable() : m.replay_track_unavailable()}
          </AlertDescription>
        </Alert>
      )}
      <span ref={fpsRef} data-visual-test-hidden className="absolute bottom-1 right-24 text-sm font-mono text-app-text-dim/50 px-1 py-0.5" />

      {/* View toggles */}
      {!hideControls && (
        <div className="absolute top-2 left-2 flex max-w-[65%] flex-wrap gap-1">
          <ToggleButton
            label={toggles.solid === "solid" ? m.carwire_solid() : toggles.solid === "hidden" ? m.carwire_hidden() : m.carwire_wire()}
            active={toggles.solid !== "wire"}
            onClick={() =>
              setToggles((prev) => ({
                ...prev,
                solid: prev.solid === "wire" ? "solid" : prev.solid === "solid" ? "hidden" : "wire",
              }))
            }
          />
          {!minimal && (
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
              items={viewToggleItems}
            />
          )}
          {minimal && (
            <div className="flex items-center gap-2 rounded border border-app-border-input bg-app-surface-alt/80 px-2 py-1">
              <Switch size="sm" checked={toggles.dimensions} aria-label={m.carwire_dims()} onCheckedChange={(checked) => setToggles((previous) => ({ ...previous, dimensions: checked }))} />
              <span className="text-app-micro font-semibold uppercase tracking-wider text-app-text-muted">{m.carwire_dims()}</span>
            </div>
          )}
        </div>
      )}

      {/* Camera presets + steering indicator */}
      {!hideControls && (
        <div className="absolute top-2 right-2 flex flex-col gap-2 items-end">
          <div className="flex flex-col gap-1">
            {(Object.keys(VIEW_PRESETS) as ViewPreset[]).map((key) => (
              <ToggleButton key={key} label={key} active={viewPreset === key} onClick={() => setViewPreset(key)} />
            ))}
          </div>
        </div>
      )}

      {/* Model edit controls (minimal/car viewer mode) */}
      {!hideControls && minimal && !editMode && carModel.hasModel && (
        <Button
          onClick={() => setEditMode(true)}
          className="absolute bottom-2 left-2 px-2 py-1 text-app-caption rounded bg-app-surface-alt/80 border border-app-border-input text-app-text-muted hover:text-app-text transition-colors"
        >
          {m.label_edit_model()}
        </Button>
      )}
      {!hideControls && minimal && editMode && (
        <div className="absolute bottom-2 left-2 bg-app-bg/90 rounded-lg border border-app-border p-2 text-app-caption font-mono space-y-1.5" style={{ minWidth: 220 }}>
          <div className="flex items-center justify-between">
            <span className="text-app-text-muted uppercase tracking-wider">{m.label_model_offset()}</span>
            <div className="flex gap-1">
              <Button
                onClick={async () => {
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
                }}
                className={`px-1.5 py-0.5 rounded border transition-colors ${
                  saveStatus === "saved" ? "bg-status-success text-app-on-filled border-status-success" : "bg-status-success/80 hover:bg-status-success text-app-on-filled border-status-success/30"
                }`}
              >
                {saveStatus === "saving" ? "..." : saveStatus === "saved" ? m.carwire_saved() : "Save"}
              </Button>
              <Button
                onClick={() => {
                  setEditMode(false);
                  setModelOffsetX(carModel.glbOffsetX ?? 0);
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
      )}

      {/* Input bars removed — shown on 2D track map panel + 3D input overlay */}
    </div>
  );
});
