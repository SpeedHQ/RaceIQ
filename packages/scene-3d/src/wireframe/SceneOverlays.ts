import * as THREE from "three/webgpu";
import type { TelemetryVariableId } from "@raceiq/shared/telemetry/catalog/generated/telemetry-catalog.types";
import type { AnalysisTelemetryMetric, AnalysisTelemetryModel, SuspensionTravelRangeMm } from "@raceiq/shared/games/types";
import { normalizeSuspensionTravel } from "../suspension";
import { steeringWheelYaw, THREE_COLORS, visualWheelRotationSpeed } from "../wireframe-utils";
import { semanticNumber, type SemanticAnalysisFrame } from "../semantic-frame";
import { tireTemperatureReadings, type TireTemperatureReading } from "../tire-temperature-profile"
import { buildLoadTrail } from "./CarScene";
import { createCurbMarkerResource, disposeCurbMarkerResource, updateCurbMarkerResource, type CurbMarkerResource } from "./CurbMarkers";
import { createDimensionLineResource, disposeDimensionLineResource, updateDimensionLineResource, type DimensionLineResource } from "./DimensionLines";
import { createInputOverlayResource, disposeInputOverlayResource, updateInputOverlayResource, type InputOverlayResource } from "./InputOverlay";
import { createRetainedGrid, createRibbonPool, disposeRibbonPool, updateRibbonPool, type RetainedGrid, type RibbonPool } from "./LineResources";
import type { ScenePose } from "./ScenePlacement";
import type { SceneRuntimeConfig, SceneSource } from "./SceneRuntime";
import { createSuspensionSpringResource, disposeSuspensionSpringResource, updateSuspensionSpringResource, type SuspensionSpringResource } from "./SuspensionSpring";
import { createTireTrailResource, disposeTireTrailResource, updateTireTrailResource, wheelRadius, type TireTrailResource } from "./TireTrails";
import { createTrackBoundaryResource, createTrackLineResource, disposeTrackBoundaryResource, disposeTrackLineResource, updateTrackBoundaryResource, updateTrackLineResource, type TrackBoundaryResource, type TrackLineResource } from "./TrackElements";
import { disposeWheelResource, setWheelSpin, updateWheelResource, type WheelResource } from "./Wheel";
import { createAnalysisWheels } from "./AnalysisWheels";
import { resolveWheelStates } from "@raceiq/analysis-core/racing/analysis/metric-values";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { createWheelLabelResource, disposeWheelLabelResource, updateWheelLabelResource, updateWheelLabelScale, type WheelLabelConfig, type WheelLabelResource } from "./WheelLabels";
import { createDrivetrainResource, type DrivetrainResource } from "./Drivetrain";

const wheelValue = (frame: SemanticAnalysisFrame, id: keyof SemanticAnalysisFrame["values"], index: number): number => {
  const values = frame.values[id];
  return Array.isArray(values) && typeof values[index] === "number" && Number.isFinite(values[index]) ? values[index] : 0;
};
type SceneReadingPolicy = "continuous" | "pit-snapshot" | "static";

/** Only snapshot/setup channels may retain an aged observation, with historical labeling. */
const validSceneReading = (frame: SemanticAnalysisFrame, id: string, value: number | null, policy: SceneReadingPolicy = "continuous"): number | null => {
  const state = frame.states[id], freshness = frame.freshness[id];
  if (value == null || !Number.isFinite(value) || (state !== undefined && state !== "ok" && state !== "stale")) return null;
  if (freshness !== undefined && freshness !== "fresh" && freshness !== "stale") return null;
  if (policy === "continuous" && (state === "stale" || freshness === "stale")) return null;
  return value;
};

export const readSceneWheelValue = (frame: SemanticAnalysisFrame, id: string, index: number, policy: SceneReadingPolicy = "continuous"): number | null => {
  const values = frame.values[id], value = Array.isArray(values) ? values[index] : undefined;
  return validSceneReading(frame, id, typeof value === "number" ? value : null, policy);
};

export function sceneTemperatureReadings(frame: SemanticAnalysisFrame, index: number, side: "left" | "right", primaryId: TelemetryVariableId, policy: SceneReadingPolicy): TireTemperatureReading[] {
  const kind = primaryId === "tire.temperature.core" ? "core" : primaryId.includes("carcass") ? "carcass" : "surface";
  return tireTemperatureReadings(frame, index, side, primaryId, kind).map((reading) => {
    const semanticId = reading.kind === "inner" || reading.kind === "middle" || reading.kind === "outer"
      ? `tire.temperature.surface.${reading.kind}`
      : reading.kind === "core" ? "tire.temperature.core"
      : reading.kind === "carcass" && !primaryId.includes("carcass") ? "tire.temperature.carcass.representative"
      : primaryId;
    return { ...reading, value: validSceneReading(frame, semanticId, reading.value, semanticId.includes("carcass") ? policy : "continuous") };
  });
}

const readingPolicy = (metric: AnalysisTelemetryMetric): SceneReadingPolicy => metric.source === "direct" ? metric.freshness : "continuous";
const isPitSnapshot = (metric: AnalysisTelemetryMetric) => metric.source === "direct" && metric.freshness === "pit-snapshot";
const hasContinuousWearRate = ({ tireWearRate }: AnalysisTelemetryModel) => tireWearRate.source === "direct" && tireWearRate.freshness === "continuous";
const isStale = (frame: SemanticAnalysisFrame, id: string) => frame.states[id] === "stale" || frame.freshness[id] === "stale";

function scenePose(frame: SemanticAnalysisFrame, cursorIdx: number, poses: SceneRuntimeConfig["poses"]): ScenePose | null | undefined {
  if (poses) return poses[cursorIdx];
  const x = semanticNumber(frame, "motion.position-x"), z = semanticNumber(frame, "motion.position-z"), yaw = semanticNumber(frame, "motion.yaw");
  return x !== null && z !== null && yaw !== null ? { x, z, yaw, source: "native" } : null;
}

/** The game's own 0–1 travel when all four wheels have it, otherwise travel in metres scaled to the car's range. */
function sceneSuspension(frame: SemanticAnalysisFrame, range: SuspensionTravelRangeMm): readonly number[] {
  const normalized = frame.values["suspension.norm-suspension-travel"];
  if (Array.isArray(normalized) && normalized.length >= 4 &&
    Number.isFinite(normalized[0]) && Number.isFinite(normalized[1]) &&
    Number.isFinite(normalized[2]) && Number.isFinite(normalized[3])) return normalized as number[];
  return normalizeSuspensionTravel(frame.values["suspension.suspension-travel-m"] as unknown[], range);
}

const isRearWheel = (index: number) => index >= 2;
const wheelSide = (index: number): "left" | "right" => index % 2 === 0 ? "left" : "right";
const wheelX = (carModel: SceneRuntimeConfig["carModel"], index: number) => isRearWheel(index) ? -carModel.halfWheelbase : carModel.halfWheelbase;
const wheelZ = (carModel: SceneRuntimeConfig["carModel"], index: number) => (index % 2 === 0 ? -1 : 1) * (isRearWheel(index) ? carModel.halfRearTrack : carModel.halfFrontTrack);

const wheelWidth = (carModel: SceneRuntimeConfig["carModel"], index: number) => (isRearWheel(index) ? carModel.rearTireWidth : carModel.frontTireWidth) ?? 0.3;

/** Track geometry only lines up with a pose from the same position frame. */
const isPoseFrom = (pose: ScenePose | null | undefined, source: ScenePose["source"] = "native"): pose is ScenePose => pose?.source === source;

function readWear(frame: SemanticAnalysisFrame, index: number, { tireHealth }: AnalysisTelemetryModel): number | null {
  const wear = tireHealth.source === "unavailable" ? null : readSceneWheelValue(frame, "tires.tire-wear", index, readingPolicy(tireHealth));
  return wear !== null && wear >= 0 && wear <= 1 ? wear : null;
}

/** Whether a label shows a value kept from an earlier pit stop or setup instead of a live one. */
function isHistoricalSnapshot(frame: SemanticAnalysisFrame, analysis: AnalysisTelemetryModel, temperatureId: string, readings: readonly TireTemperatureReading[], wear: number | null, pressure: number | null): boolean {
  if (readingPolicy(analysis.tireTemperature) !== "continuous" && isStale(frame, temperatureId) && readings.some(({ value }) => value != null)) return true;
  if (wear !== null && readingPolicy(analysis.tireHealth) !== "continuous" && isStale(frame, "tires.tire-wear")) return true;
  return pressure !== null && readingPolicy(analysis.tirePressure) !== "continuous" && isStale(frame, "tires.tire-pressure");
}

function wheelLabelConfig(frame: SemanticAnalysisFrame, index: number, config: SceneRuntimeConfig, analysis: AnalysisTelemetryModel, readings: TireTemperatureReading[], brakeTemp: number | null, wear: number | null, wearRate: number): WheelLabelConfig {
  const { tireHealth, tirePressure, tireTemperature } = analysis;
  const temperaturePolicy = readingPolicy(tireTemperature);
  const pressure = tirePressure.source === "unavailable" ? null : readSceneWheelValue(frame, "tires.tire-pressure", index, readingPolicy(tirePressure));
  const messages = config.wheelLabelMessages;
  return {
    temperatureReadings: readings,
    carcassBands: [
      readSceneWheelValue(frame, "tire.temperature.carcass.left", index, temperaturePolicy),
      readSceneWheelValue(frame, "tire.temperature.carcass.middle", index, temperaturePolicy),
      readSceneWheelValue(frame, "tire.temperature.carcass.right", index, temperaturePolicy),
    ],
    fmtTemp: config.fmtTemp, temperatureThresholds: config.temperatureThresholds, temperatureLabels: config.temperatureLabels,
    pitTemperatureLabel: messages.pitTemperature, carcassLabel: messages.carcass, pitHealthLabel: messages.pitHealth, coldPressureLabel: messages.coldPressure,
    pressureLabel: messages.pressure, brakeLabel: messages.brake, wearRateLabel: messages.wearRate, snapshotStaleLabel: messages.snapshotStale,
    displayBrakeTemp: brakeTemp !== null ? config.fmtTemp(brakeTemp) : null, brakeTemp: brakeTemp ?? 0,
    wear, wearRate,
    pressurePsi: pressure !== null && pressure > 0 ? pressure : null,
    coldPressure: tirePressure.source !== "unavailable" && tirePressure.display === "cold-pressure",
    pitHealth: isPitSnapshot(tireHealth), pitTemperature: isPitSnapshot(tireTemperature),
    pressureOptimal: config.pressureOptimal,
    historicalSnapshot: isHistoricalSnapshot(frame, analysis, config.temperatureSemanticId, readings, wear, pressure),
    side: wheelSide(index), isRear: isRearWheel(index),
  };
}

/** Persistent visual resources. One update handles same frame/history/camera snapshot as render. */
export class SceneOverlays {
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly grid: RetainedGrid;
  private readonly loadTrail: RibbonPool;
  private readonly loadDot: THREE.Mesh;
  private readonly drivetrain: DrivetrainResource;
  private wheelModel: SceneRuntimeConfig["carModel"] | null = null;
  private wheels: WheelResource[] = [];
  private labels: (WheelLabelResource | null)[] = [null, null, null, null];
  private springs: SuspensionSpringResource[] = [];
  private dimensions: DimensionLineResource | null = null;
  private measuredRacingLine: TrackLineResource | null = null;
  private racingLine: TrackLineResource | null = null;
  private boundaries: TrackBoundaryResource[] = [];
  private curbs: CurbMarkerResource | null = null;
  private trail: TireTrailResource | null = null;
  private inputs: InputOverlayResource | null = null;
  private history: SemanticAnalysisFrame[] | null = null;
  private historyGeneration = -1;
  private curbPoints: { x: number; z: number }[] = [];
  private puddlePoints: { x: number; z: number }[] = [];
  private readonly wearRates = [0, 0, 0, 0];
  private readonly previousWear = [0, 0, 0, 0];
  private previousTimestamp = 0;
  private previousSample: SemanticAnalysisFrame | null = null;
  private lastLabelUpdate = -Infinity;
  private lastLabelGeneration = -1;

  constructor(scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    this.scene = scene;
    this.camera = camera;
    this.grid = createRetainedGrid();
    scene.add(this.grid.group);
    this.loadTrail = createRibbonPool({ opacity: 0.55 });
    scene.add(this.loadTrail.group);
    this.loadDot = new THREE.Mesh(new THREE.SphereGeometry(0.04, 8, 8), new THREE.MeshBasicMaterial({ color: THREE_COLORS.loadDistribution }));
    scene.add(this.loadDot);
    this.drivetrain = createDrivetrainResource();
    scene.add(this.drivetrain.root);
  }

  private replaceWheels(config: SceneRuntimeConfig): void {
    this.labels.forEach((label) => { if (label) disposeWheelLabelResource(label); });
    this.labels = [null, null, null, null];
    for (const wheel of this.wheels) disposeWheelResource(wheel);
    this.wheels = createAnalysisWheels(this.scene, config.carModel);
    this.wheelModel = config.carModel;
    if (this.trail) { disposeTireTrailResource(this.trail); this.trail = null; }
  }

  private updateHistory(frames: SemanticAnalysisFrame[], generation: number): void {
    if (this.history === frames) {
      if (this.historyGeneration !== generation) {
        this.historyGeneration = generation;
        this.grid.resetPose();
        this.previousSample = null;
      }
      return;
    }
    this.history = frames;
    this.historyGeneration = generation;
    this.grid.resetPose();
    const curbs: { x: number; z: number }[] = [];
    const puddles: { x: number; z: number }[] = [];
    for (const frame of frames) {
      const x = semanticNumber(frame, "motion.position-x"), z = semanticNumber(frame, "motion.position-z");
      if (x == null || z == null) continue;
      const curb = frame.values["tires.wheel-on-rumble-strip"];
      const puddle = frame.values["tires.wheel-in-puddle-depth"];
      if (Array.isArray(curb) && curb.some((value) => typeof value === "number" && value > 0)) curbs.push({ x, z });
      if (Array.isArray(puddle) && puddle.some((value) => typeof value === "number" && value > 0)) puddles.push({ x, z });
    }
    this.curbPoints = curbs;
    this.puddlePoints = puddles;
    if (this.inputs) this.inputs.indexSource = null;
    this.previousSample = null;
  }

  private updateGrid(pose: ScenePose | null | undefined, visible: boolean): void {
    this.grid.group.visible = visible;
    if (visible) this.grid.updatePose(pose?.x ?? 0, pose?.z ?? 0, pose?.yaw ?? 0);
    else this.grid.resetPose();
  }

  /** Labels are repainted at most ten times a second while playing; a recording needs every frame. */
  private claimLabelRefresh(source: SceneSource | null, now: number, generation: number): boolean {
    const refresh = !source?.playing || source.recording || now - this.lastLabelUpdate >= 100 || generation !== this.lastLabelGeneration;
    if (refresh) { this.lastLabelUpdate = now; this.lastLabelGeneration = generation; }
    return refresh;
  }

  private updateWearRate(frame: SemanticAnalysisFrame, index: number, wear: number | null, continuous: boolean): void {
    if (this.previousSample === frame) return;
    const previous = this.previousWear[index];
    const dt = ((semanticNumber(frame, "diagnostics.timestamp-ms") ?? 0) - this.previousTimestamp) / 1000;
    if (continuous && dt > 0 && dt < 1 && wear !== null && Number.isFinite(previous)) this.wearRates[index] = this.wearRates[index] * 0.9 + (previous - wear) / dt * 0.1;
    else this.wearRates[index] = 0;
    if (wear !== null) this.previousWear[index] = wear;
  }

  private updateWheel(index: number, frame: SemanticAnalysisFrame, config: SceneRuntimeConfig, source: SceneSource | null, analysis: AnalysisTelemetryModel, locked: boolean, speed: number, steering: number, elapsed: number, now: number, generation: number, refreshLabel: boolean): void {
    const { carModel } = config, isRear = isRearWheel(index), side = wheelSide(index);
    const radius = wheelRadius(carModel, index);
    const { tireTemperature } = analysis;
    const readings = tireTemperature.source === "unavailable" ? [] : sceneTemperatureReadings(frame, index, side, config.temperatureSemanticId, readingPolicy(tireTemperature));
    const brakeTemp = readSceneWheelValue(frame, "brakes.brake-temp", index);
    const wear = readWear(frame, index, analysis);
    this.updateWearRate(frame, index, wear, hasContinuousWearRate(analysis));
    const wheel = this.wheels[index];
    updateWheelResource(wheel, { position: [wheelX(carModel, index), 0, wheelZ(carModel, index)], steerAngle: isRear ? 0 : steering, rimColor: "var(--app-accent)", temperatureReadings: readings, temperatureThresholds: config.temperatureThresholds, brakeTemp: brakeTemp ?? 0, side, isRear, onCurb: false, puddleDepth: wheelValue(frame, "tires.wheel-in-puddle-depth", index), tireRadius: radius, tireWidth: wheelWidth(carModel, index) });
    this.spinWheel(wheel, index, frame, source, locked, speed, radius, analysis.wheelRotation.source !== "unavailable", elapsed);
    if (!config.toggles.wheelInfo) {
      const label = this.labels[index];
      if (label) label.sprite.visible = false;
      return;
    }
    const labelConfig = wheelLabelConfig(frame, index, config, analysis, readings, brakeTemp, wear, hasContinuousWearRate(analysis) ? this.wearRates[index] : 0);
    this.showWheelLabel(index, wheel, labelConfig, source, now, generation, refreshLabel);
  }

  private spinWheel(wheel: WheelResource, index: number, frame: SemanticAnalysisFrame, source: SceneSource | null, locked: boolean, speed: number, radius: number, rotationAvailable: boolean, elapsed: number): void {
    const measured = frame.values["tires.wheel-rotation-speed"];
    const rotationSpeed = locked ? 0 : visualWheelRotationSpeed(Array.isArray(measured) ? measured[index] : undefined, speed, radius, rotationAvailable);
    setWheelSpin(wheel, rotationSpeed, elapsed, source?.playbackSpeed ?? 1, !!source?.playing);
  }

  private showWheelLabel(index: number, wheel: WheelResource, labelConfig: WheelLabelConfig, source: SceneSource | null, now: number, generation: number, refresh: boolean): void {
    let label = this.labels[index];
    if (!label) {
      label = createWheelLabelResource(this.scene, labelConfig);
      wheel.root.add(label.sprite);
      this.labels[index] = label;
    }
    if (refresh) updateWheelLabelResource(label, labelConfig, now, generation, !!source?.playing && !source.recording);
    updateWheelLabelScale(label, this.camera);
    label.sprite.visible = true;
  }

  private updateSpring(index: number, config: SceneRuntimeConfig, suspension: readonly number[], stroke: number, viewportHeight: number): void {
    let spring = this.springs[index];
    if (!config.toggles.springs) {
      if (spring) spring.spring.group.visible = spring.rod.group.visible = false;
      return;
    }
    if (!spring) spring = this.springs[index] = createSuspensionSpringResource(this.scene);
    const x = wheelX(config.carModel, index), z = wheelZ(config.carModel, index);
    const inboard = z > 0 ? z - 0.35 : z + 0.35;
    const travel = Number(suspension[index]);
    const drop = -(travel - 0.5) * stroke;
    updateSuspensionSpringResource(spring, this.camera, [x, 0.23 + drop, inboard], [x, 0, inboard], travel, config.suspThresholds[index]!, viewportHeight);
    spring.spring.group.visible = spring.rod.group.visible = true;
  }

  /** A dot at the point the springs carry the most load, with its recent path. */
  private updateLoad(frames: SemanticAnalysisFrame[], cursorIdx: number, { carModel, toggles }: SceneRuntimeConfig, suspension: readonly number[], stroke: number, viewportHeight: number, suspensionRange: SuspensionTravelRangeMm): void {
    this.loadDot.visible = this.loadTrail.group.visible = toggles.springs;
    if (!toggles.springs) return;
    const { halfWheelbase: wb, halfFrontTrack: ft, halfRearTrack: rt } = carModel;
    const s0 = Number(suspension[0]), s1 = Number(suspension[1]), s2 = Number(suspension[2]), s3 = Number(suspension[3]);
    const base = Math.min(s0, s1, s2, s3), maximum = Math.max(s0, s1, s2, s3);
    const o0 = s0 - base, o1 = s1 - base, o2 = s2 - base, o3 = s3 - base;
    const sum = o0 + o1 + o2 + o3;
    const loadX = sum > 1e-4 ? (wb * (o0 + o1 - o2 - o3) / sum) * Math.min(1, maximum) : 0;
    const loadZ = sum > 1e-4 ? (((-ft + 0.35) * o0 + (ft - 0.35) * o1 + (-rt + 0.35) * o2 + (rt - 0.35) * o3) / sum) * Math.min(1, maximum) : 0;
    const y = 0.23 - ((s0 + s1 + s2 + s3) / 4 - 0.5) * stroke;
    this.loadDot.position.set(loadX, y, loadZ);
    const trail = buildLoadTrail(frames, cursorIdx, suspensionRange, wb, ft, rt);
    updateRibbonPool(this.loadTrail, this.camera, [trail.map(([x, z]) => ({ x, y, z, color: THREE_COLORS.loadDistribution, alpha: 0.55 }))], 1.2, viewportHeight);
  }

  /** Shows the line when it has a path, and returns its resource, created at first use. */
  private showTrackLine(line: TrackLineResource | null, path: Parameters<typeof updateTrackLineResource>[2] | null | undefined, pose: ScenePose | null | undefined, width: number, opacity: number, height: number, viewportHeight: number, autoOrbit: boolean): TrackLineResource | null {
    if (!path?.length || !pose) {
      if (line) line.pool.group.visible = false;
      return line;
    }
    const shown = line ?? createTrackLineResource(this.scene, THREE_COLORS.trackRacingLine, width, opacity, height);
    updateTrackLineResource(shown, this.camera, path, pose, viewportHeight, autoOrbit ? 80 : undefined);
    shown.pool.group.visible = true;
    return shown;
  }

  /** A measured lap and the game's own racing line live in different position frames, so only the pose's line shows. */
  private updateRacingLines({ toggles, measuredPath, boundaries, autoOrbit }: SceneRuntimeConfig, pose: ScenePose | null | undefined, viewportHeight: number): void {
    const source = toggles.racingLine ? pose?.source : undefined;
    this.measuredRacingLine = this.showTrackLine(this.measuredRacingLine, source === "measured" ? measuredPath : null, pose, 2, 0.95, -0.42, viewportHeight, autoOrbit);
    this.racingLine = this.showTrackLine(this.racingLine, source === "native" ? boundaries?.raceLine : null, pose, 4, 1, -0.435, viewportHeight, autoOrbit);
  }

  private updateBoundaries({ toggles, boundaries, boundarySpace, carModel, autoOrbit }: SceneRuntimeConfig, pose: ScenePose | null | undefined): void {
    for (const resource of this.boundaries) resource.left.visible = resource.right.visible = false;
    if (!toggles.track || !boundaries || !isPoseFrom(pose, boundarySpace)) return;
    const distance = autoOrbit ? 80 : undefined;
    this.showBoundary(0, boundaries, pose, carModel.tireRadius, distance);
    const count = boundaries.additionalSections?.length ?? 0;
    for (let index = 0; index < count; index++) this.showBoundary(index + 1, boundaries.additionalSections![index], pose, carModel.tireRadius, distance);
  }

  private showBoundary(index: number, section: Parameters<typeof updateTrackBoundaryResource>[1], pose: ScenePose, tireRadius: number, distance: number | undefined): void {
    const resource = this.boundaries[index] ??= createTrackBoundaryResource(this.scene);
    updateTrackBoundaryResource(resource, section, pose, tireRadius, distance);
    resource.left.visible = resource.right.visible = true;
  }

  private updateCurbs(frame: SemanticAnalysisFrame, frames: SemanticAnalysisFrame[], { toggles, carModel }: SceneRuntimeConfig, pose: ScenePose | null | undefined): void {
    const visible = toggles.track && frames.length > 0 && isPoseFrom(pose);
    if (visible) {
      if (!this.curbs) this.curbs = createCurbMarkerResource(this.scene);
      updateCurbMarkerResource(this.curbs, this.curbPoints, this.puddlePoints, frame, -carModel.tireRadius);
    }
    if (this.curbs) this.curbs.curb.mesh.visible = this.curbs.puddle.mesh.visible = visible;
  }

  private updateTrail(frames: SemanticAnalysisFrame[], cursorIdx: number, config: SceneRuntimeConfig, pose: ScenePose | null | undefined): void {
    const visible = config.toggles.trails && isPoseFrom(pose);
    if (visible) {
      if (!this.trail) this.trail = createTireTrailResource(this.scene, config.carModel);
      updateTireTrailResource(this.trail, frames, cursorIdx, config.gameId);
    }
    if (this.trail) this.trail.mesh.visible = visible;
  }

  private updateInputs(frame: SemanticAnalysisFrame, frames: SemanticAnalysisFrame[], config: SceneRuntimeConfig, pose: ScenePose | null | undefined, viewportHeight: number): void {
    const visible = config.toggles.inputs && frames.length > 0 && !!pose;
    if (visible) {
      if (!this.inputs) this.inputs = createInputOverlayResource(this.scene);
      updateInputOverlayResource(this.inputs, this.camera, frames, frame, viewportHeight, pose, config.poses);
    }
    if (this.inputs) this.inputs.throttle.group.visible = this.inputs.brake.group.visible = visible;
  }

  private updateDimensions({ toggles, carModel }: SceneRuntimeConfig, viewportHeight: number): void {
    const visible = toggles.dimensions;
    if (visible) {
      if (!this.dimensions) this.dimensions = createDimensionLineResource(this.scene);
      updateDimensionLineResource(this.dimensions, this.camera, carModel, viewportHeight);
    }
    if (!this.dimensions) return;
    for (const pool of this.dimensions.lines) pool.group.visible = visible;
    for (const label of this.dimensions.labels) label.sprite.visible = visible;
  }

  private updateWheels(frame: SemanticAnalysisFrame, config: SceneRuntimeConfig, source: SceneSource | null, now: number, elapsed: number, generation: number, suspension: readonly number[], stroke: number, viewportHeight: number): void {
    const adapter = getGame(config.gameId);
    const steering = steeringWheelYaw(semanticNumber(frame, "inputs.steer") ?? adapter.steeringCenter, adapter);
    const analysis = resolveAnalysisTelemetry(adapter);
    const states = resolveWheelStates(frame, analysis.traction);
    const speed = semanticNumber(frame, "motion.speed") ?? 0;
    const refreshLabels = this.claimLabelRefresh(source, now, generation);
    for (let index = 0; index < 4; index++) {
      this.updateWheel(index, frame, config, source, analysis, states[index]?.state === "lockup", speed, steering, elapsed, now, generation, refreshLabels);
      this.updateSpring(index, config, suspension, stroke, viewportHeight);
    }
    if (this.previousSample !== frame) { this.previousSample = frame; this.previousTimestamp = semanticNumber(frame, "diagnostics.timestamp-ms") ?? 0; }
  }

  update(frame: SemanticAnalysisFrame, frames: SemanticAnalysisFrame[], cursorIdx: number, config: SceneRuntimeConfig, source: SceneSource | null, now: number, elapsed: number, generation: number, viewportHeight: number, suspensionRange: SuspensionTravelRangeMm): void {
    if (this.wheelModel !== config.carModel) this.replaceWheels(config);
    this.updateHistory(frames, source?.seekGeneration ?? 0);
    const { carModel, toggles } = config;
    const pose = scenePose(frame, cursorIdx, config.poses);
    this.updateGrid(pose, toggles.grid);
    const suspension = sceneSuspension(frame, suspensionRange);
    const stroke = carModel.suspStroke ?? 0.08;
    this.updateWheels(frame, config, source, now, elapsed, generation, suspension, stroke, viewportHeight);
    this.updateLoad(frames, cursorIdx, config, suspension, stroke, viewportHeight, suspensionRange);
    this.drivetrain.root.visible = toggles.drivetrain;
    if (toggles.drivetrain) this.drivetrain.update(carModel);
    this.updateRacingLines(config, pose, viewportHeight);
    this.updateBoundaries(config, pose);
    this.updateCurbs(frame, frames, config, pose);
    this.updateTrail(frames, cursorIdx, config, pose);
    this.updateInputs(frame, frames, config, pose, viewportHeight);
    this.updateDimensions(config, viewportHeight);
  }

  dispose(): void {
    this.grid.dispose(); this.grid.group.removeFromParent();
    disposeRibbonPool(this.loadTrail); this.loadTrail.group.removeFromParent();
    this.loadDot.removeFromParent(); this.loadDot.geometry.dispose(); (this.loadDot.material as THREE.Material).dispose();
    this.drivetrain.dispose();
    for (const label of this.labels) if (label) disposeWheelLabelResource(label);
    for (const wheel of this.wheels) disposeWheelResource(wheel);
    for (const spring of this.springs) disposeSuspensionSpringResource(spring);
    if (this.dimensions) disposeDimensionLineResource(this.dimensions);
    if (this.racingLine) disposeTrackLineResource(this.racingLine);
    if (this.measuredRacingLine) disposeTrackLineResource(this.measuredRacingLine);
    for (const resource of this.boundaries) disposeTrackBoundaryResource(resource);
    if (this.curbs) disposeCurbMarkerResource(this.curbs);
    if (this.trail) disposeTireTrailResource(this.trail);
    if (this.inputs) disposeInputOverlayResource(this.inputs);
  }
}
