import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { ClippingGroup, WebGPURenderer } from "three/webgpu";
import { createRibbonPool, updateRibbonPool, disposeRibbonPool, type RibbonPool, type RibbonRun } from "@raceiq/scene-3d/wireframe/LineResources";
import type { ReplaySession, SpectateController, SpectateLap, SpectatePose, SpectateReading, SpectateSample, SpectateSnapshot } from "@raceiq/lap-replay-contracts";
import type { TrackMapBoundaries } from "../contracts/host"
import type { Point } from "@raceiq/shared/racing/tracks/track-info";
import type { ReplayModelResources } from "../contracts/host";
import { createCarBody, type CarBodyInstance } from "@raceiq/scene-3d/wireframe/CarBody";
import type { CarModelEnrichment } from "@raceiq/scene-3d/model-types";


import { resolveCssColor, resolveCssFont } from "@raceiq/scene-3d/rendering/css-values";
import { streamVenue, type VenueLines, type VenueRoute, type VenueStream, type VenueStyle } from "@raceiq/scene-3d/rendering/venue-stream";
import { applyAlignment, computeAlignment } from "@raceiq/shared/racing/tracks/geometry/points";
import { controlInputPercent } from "@raceiq/scene-3d/vehicle-dynamics";
import { SCENE_PRESENTATION } from "@raceiq/scene-3d/wireframe-utils";
import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { disposeWheelResource, type WheelResource } from "@raceiq/scene-3d/wireframe/Wheel";
import { createAnalysisWheels, updateAnalysisWheels, type AnalysisWheelConfig } from "@raceiq/scene-3d/wireframe/AnalysisWheels";
import { createDrivetrainResource, type DrivetrainResource } from "@raceiq/scene-3d/wireframe/Drivetrain";
import { createWheelLabelResource, disposeWheelLabelResource, updateWheelLabelResource, updateWheelLabelScale, type WheelLabelConfig, type WheelLabelResource } from "@raceiq/scene-3d/wireframe/WheelLabels";
import { CONTACT_DROP_M, createFullTireTrail, createTireTrailResource, updateTireTrailResource, disposeTireTrailResource, type TireTrailResource } from "@raceiq/scene-3d/wireframe/TireTrails";
import { createSuspensionSpringResource, disposeSuspensionSpringResource, updateSuspensionSpringResource, type SuspensionSpringResource } from "@raceiq/scene-3d/wireframe/SuspensionSpring";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import { meanHeave, suspensionHeave } from "@raceiq/scene-3d/suspension";
import { chassisAttitude, replaySpringThresholds, replaySpringTravel, resolveLapSuspension, SCENE_ATTITUDE_SIGNS, type LapSuspension } from "./replay-suspension";
import { buildSpectateFocus, inputChannelFraction, inputFocusColor, type SpectateFocus } from "./spectate-focus";
import { createInputWall, disposeInputWall, updateInputWall, type InputWall } from "./input-wall";
import { focusLaneWidth, focusZoomBlend, offsetFocusLane, projectFocusCenterline, sampleFocusLane, smallestAvailableModelLength, zoomIndicatorPosition, type FocusCenterPoint, type TimedFocusPoint } from "./spectate-focus-lanes";
import { isLapComplete, lapFrame, lapFramePose } from "./spectate-frames";
import { sampleMotion, spectateSamplePosition } from "./spectate-replay";
import { liftTrackLine, recordedTrackElevation, replayElevationAtTime, replayElevations, type TrackPoint3 } from "./spectate-elevation";
const color = (name: string) => resolveCssColor(`var(${name})`);
import { hasTelemetryGap } from "../shared/prepare-samples";
import { buildRaceLineSpread, type RaceLineSpread } from "./spectate-line-spread";
import { venueSky } from "@raceiq/scene-3d/rendering/venue-sky";
import { pointBounds } from "@raceiq/shared/racing/tracks/projection";
import { loadInstalledVenue, sceneApis, venueSource } from "@raceiq/scene-3d/rendering/venue-source";
import { replaySceneryFailure, type ReplaySceneryFailure, type ReplaySceneryPreload } from "./replay-scenery-source";
import type { PersonalLineMarker, PersonalLineScene, SpectateSceneFetch } from "./spectate-scene-worker-protocol";
import type { FieldUpdate } from "./replay-field";
import { ReplayFieldCars } from "./replay-field-cars";

const PERSONAL_PHASE_INDEX = { brake: 0, corner: 1, throttle: 2, full: 3 } as const;
const PERSONAL_PHASE_COLORS = [0xef4444, 0xf59e0b, 0x22c55e, 0x38bdf8].map((hex) => new THREE.Color(hex));
const MARKER_ACCENTS = { brake: "#ef4444", "throttle-on": "#facc15", throttle: "#22c55e" } as const;
const MARKER_COLORS = { brake: new THREE.Color(MARKER_ACCENTS.brake), "throttle-on": new THREE.Color(MARKER_ACCENTS["throttle-on"]), throttle: new THREE.Color(MARKER_ACCENTS.throttle) } as const;
const MARKER_RING_COLOR = new THREE.Color(0xffffff);
const MARKER_SCALE = 3;
const MARKER_RING_SCALE = 4.2;
const EXCURSION_COLOR = new THREE.Color(0xd946ef);
const EXCURSION_FULL_SCALE = 2.6;
const EXCURSION_PARTIAL_SCALE = 1.6;
const PERSONAL_LINE_LIFT = 0.15;
const ELEVATION_SAMPLE_LIMIT = 2000;
interface PersonalLineSpecial { offset: number; scale: number; color: THREE.Color }
interface PlacedPersonalMarker extends PersonalLineMarker { index: number; position: THREE.Vector3 }
interface BannerLayout { width: number; height: number; anchorX: number; anchorY: number }
interface PersonalBannerSlot { sprite: THREE.Sprite; stem: number; marker: PlacedPersonalMarker | null; left: boolean; layout: BannerLayout }
const BANNER_TEXTURE_SCALE = 2;
const BANNER_PADDING = 12;
const BANNER_GLOW = 14;
const BANNER_STEM = 56;
/** Extra stem for the full-throttle banner shown with its throttle-on banner, so the two boxes stack instead of overlapping. */
const BANNER_STACK = 80;
const CAR_SEARCH_WINDOW = 80;
const CAR_RESCAN_DISTANCE = 30;
interface PersonalLineData {
  positions: number[];
  phases: number[];
  specialPositions: number[];
  specials: PersonalLineSpecial[];
  markers: PlacedPersonalMarker[];
  brakeMarkers: number;
  throttleMarkers: number;
  excursionSegments: number;
}
interface BannerFonts { heading: string; value: string; detail: string }
interface BannerGeometry {
  boxWidth: number; boxHeight: number; width: number; height: number;
  left: number; top: number; dotY: number; stemX: number; stemLine: number;
  onLeft: boolean;
}
function measureBannerText(context: OffscreenCanvasRenderingContext2D, font: string, text: string, spacing = "0px"): number {
  context.font = font;
  context.letterSpacing = spacing;
  return context.measureText(text).width;
}
function bannerGeometry(textWidth: number, hasDetail: boolean, onLeft: boolean, stem: number): BannerGeometry {
  const boxWidth = Math.ceil(textWidth) + BANNER_PADDING * 2;
  const boxHeight = hasDetail ? 72 : 54;
  const width = BANNER_GLOW + boxWidth + 1;
  const height = 1 + boxHeight + stem + BANNER_GLOW;
  const left = onLeft ? 1 : BANNER_GLOW;
  const stemX = onLeft ? left + boxWidth : left;
  return {
    boxWidth, boxHeight, width, height, left, stemX, onLeft,
    top: 1,
    dotY: height - BANNER_GLOW,
    stemLine: onLeft ? stemX - 0.75 : stemX + 0.75,
  };
}
function drawBannerBox(context: OffscreenCanvasRenderingContext2D, g: BannerGeometry, accent: string) {
  context.globalAlpha = 0.94;
  context.fillStyle = color("--app-surface");
  context.beginPath();
  context.roundRect(g.left, g.top, g.boxWidth, g.boxHeight, g.onLeft ? [8, 0, 0, 8] : [0, 8, 8, 0]);
  context.fill();
  context.globalAlpha = 1;
  context.strokeStyle = color("--app-border");
  context.lineWidth = 1;
  context.stroke();
  context.fillStyle = accent;
  context.fillRect(g.stemLine - 0.75, g.top, 1.5, g.boxHeight);
  context.strokeStyle = accent;
  context.lineWidth = 1.5;
  context.beginPath();
  context.moveTo(g.stemLine, g.top + g.boxHeight);
  context.lineTo(g.stemLine, g.dotY);
  context.stroke();
  const glow = context.createRadialGradient(g.stemX, g.dotY, 0, g.stemX, g.dotY, BANNER_GLOW);
  glow.addColorStop(0, `${accent}66`);
  glow.addColorStop(1, `${accent}00`);
  context.fillStyle = glow;
  context.beginPath();
  context.arc(g.stemX, g.dotY, BANNER_GLOW, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = accent;
  context.beginPath();
  context.arc(g.stemX, g.dotY, 6, 0, Math.PI * 2);
  context.fill();
}
function drawBannerText(context: OffscreenCanvasRenderingContext2D, g: BannerGeometry, banner: PersonalLineMarker["banner"], fonts: BannerFonts, accent: string) {
  context.textBaseline = "alphabetic";
  context.textAlign = "left";
  const textLeft = g.left + BANNER_PADDING;
  context.font = fonts.heading;
  context.letterSpacing = "2px";
  context.fillStyle = accent;
  context.fillText(banner.heading, textLeft, g.top + 20);
  context.font = fonts.value;
  context.letterSpacing = "0px";
  context.fillStyle = color("--app-text");
  context.fillText(banner.value, textLeft, g.top + 42);
  if (banner.detail) {
    context.font = fonts.detail;
    context.fillStyle = color("--app-text-muted");
    context.fillText(banner.detail, textLeft, g.top + 62);
  }
}
function nearestLineIndex(distance: readonly number[], at: number): number {
  let low = 0, high = distance.length - 1;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (distance[mid]! < at) low = mid + 1; else high = mid;
  }
  return distance.length ? low : -1;
}
const CHASE_CAMERA_PHI = 1.15;
const OVERHEAD_CAMERA_PHI = 0.35;

export function estimatedRaceLineSegments(samples: readonly SpectateSample[], opponent = false, maximumGapSeconds?: number, elevations = replayElevations(samples, !opponent)): number[] {
  const positions: number[] = [];
  for (let i = 1; i < samples.length; i++) {
    const previous = samples[i - 1]!, sample = samples[i]!;
    const px = previous.values["motion.position-x"], pz = previous.values["motion.position-z"];
    const x = sample.values["motion.position-x"], z = sample.values["motion.position-z"];
    const gap = sample.time - previous.time;
    if (!Number.isFinite(previous.time) || !Number.isFinite(sample.time) || sample.time < previous.time
      || (opponent && previous.frame && sample.frame && sample.frame.sequence <= previous.frame.sequence)
      || (opponent ? gap <= 0.1 || gap > 1 : !hasTelemetryGap(previous.time, sample.time, maximumGapSeconds) || gap > 1)
      || typeof px !== "number" || !Number.isFinite(px) || typeof pz !== "number" || !Number.isFinite(pz)
      || typeof x !== "number" || !Number.isFinite(x) || typeof z !== "number" || !Number.isFinite(z)) continue;
    positions.push(px, elevations[i - 1]!, pz, x, elevations[i]!, z);
  }
  return positions;
}
export function translateEstimatedRaceLineToScene(positions: number[], origin: TrackPoint3): void {
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] -= origin.x;
    positions[i + 1] -= origin.y;
    positions[i + 2] -= origin.z;
  }
}

type TrackPoint = { x: number; z: number };
type TrackAlignment = NonNullable<ReturnType<typeof computeAlignment>>;
const WORLD_ALIGNMENT: TrackAlignment = { scale: 1, cos: 1, sin: 0, tx: 0, tz: 0, flipX: false, flipZ: false };
type TrackGeometry = {
  edgeRuns: RibbonRun[];
  edgeCount: number;
  dots: number[];
  raceLine: readonly TrackPoint[];
  centerRuns: RibbonRun[];
  source: string;
};
type TireInfoOptions = Pick<WheelLabelConfig, "fmtTemp" | "temperatureLabels" | "pitTemperatureLabel" | "carcassLabel" | "pitHealthLabel" | "coldPressureLabel" | "pressureLabel" | "brakeLabel" | "wearRateLabel" | "snapshotStaleLabel"> & {
  pressureOptimal: readonly [WheelLabelConfig["pressureOptimal"], WheelLabelConfig["pressureOptimal"]];
};
type WheelInfoState = {
  labels: (WheelLabelResource | undefined)[];
  previousWear: (number | null)[];
  wearRates: number[];
  timestamp: number | null;
  readingTime: number | null;
  lastUpdate: number;
  labelGeneration: number;
  playing: boolean | null;
  configurationGeneration: number;
  invalidationGeneration: number;
  seekGeneration: number;
};
function wheelNumber(values: Readonly<Record<string, unknown>>, id: string, index: number): number | null {
  const entries = values[id];
  const value = Array.isArray(entries) ? entries[index] : undefined;
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
export function consumedWearRate(previous: number | null, current: number | null, elapsed: number, priorRate: number): number {
  if (!(elapsed > 0 && elapsed < 1 && current !== null && previous !== null && current >= previous)) return 0;
  // Smooth over replay time, not frame count, so slow renderers converge as quickly as 60 Hz ones.
  const weight = 1 - 0.9 ** (elapsed * 60);
  return priorRate + ((current - previous) / elapsed - priorRate) * weight;
}
function hideWheelLabels(info: WheelInfoState) {
  for (const label of info.labels) if (label) label.sprite.visible = false;
}
const visibleWheelCount = (slot: Slot) => {
  let count = 0;
  for (const wheel of slot.wheels) if (wheel.root.visible) count++;
  return count;
};
const visibleSpringCount = (slot: Slot) => {
  let count = 0;
  for (const spring of slot.springs) if (spring.spring.group.visible && spring.rod.group.visible) count++;
  return count;
};
const visibleLabelCount = (slot: Slot) => {
  let count = 0;
  if (slot.wheelInfo) for (const label of slot.wheelInfo.labels) if (label?.sprite.visible) count++;
  return count;
};
const readingPose = (reading: SpectateReading | null) => reading?.pose ?? null;
const axleOffset = (model: CarModelEnrichment, wheel: number) => wheel >= 2 ? -model.halfWheelbase : model.halfWheelbase;
const halfTrack = (model: CarModelEnrichment, wheel: number) => wheel >= 2 ? model.halfRearTrack : model.halfFrontTrack;
function updateWearRates(info: WheelInfoState, reading: SpectateReading, wheelCount: number) {
  const timestamp = reading.time * 1000;
  if (timestamp === info.timestamp) return;
  const dt = info.timestamp === null ? 0 : (timestamp - info.timestamp) / 1000;
  for (let index = 0; index < wheelCount; index++) {
    const wear = wheelNumber(reading.values, "tires.tire-wear", index);
    info.wearRates[index] = consumedWearRate(info.previousWear[index], wear, dt, info.wearRates[index]!);
    info.previousWear[index] = wear;
  }
  info.timestamp = timestamp;
}
function wheelLabelConfig(values: SpectateReading["values"], index: number, temperatureReadings: WheelLabelConfig["temperatureReadings"], wearRate: number, options: TireInfoOptions, pressureOptimal: WheelLabelConfig["pressureOptimal"], temperatureThresholds: WheelLabelConfig["temperatureThresholds"]): WheelLabelConfig {
  const brakeTemp = wheelNumber(values, "brakes.brake-temp", index);
  return {
    temperatureReadings,
    carcassBands: [
      wheelNumber(values, "tire.temperature.carcass.left", index),
      wheelNumber(values, "tire.temperature.carcass.middle", index),
      wheelNumber(values, "tire.temperature.carcass.right", index),
    ],
    fmtTemp: options.fmtTemp, temperatureLabels: options.temperatureLabels,
    pitTemperatureLabel: options.pitTemperatureLabel, carcassLabel: options.carcassLabel,
    pitHealthLabel: options.pitHealthLabel, coldPressureLabel: options.coldPressureLabel,
    pressureLabel: options.pressureLabel, brakeLabel: options.brakeLabel,
    wearRateLabel: options.wearRateLabel, snapshotStaleLabel: options.snapshotStaleLabel,
    coldPressure: false,
    temperatureThresholds,
    displayBrakeTemp: brakeTemp === null ? null : options.fmtTemp(brakeTemp),
    wear: wheelNumber(values, "tires.tire-wear", index), wearRate,
    brakeTemp: brakeTemp ?? 0, pressurePsi: wheelNumber(values, "tires.tire-pressure", index),
    pressureOptimal,
    side: index % 2 === 0 ? "left" : "right", isRear: index >= 2,
  };
}
export function wheelHistoryDiscontinuity(previousTime: number | null, nextTime: number, previousSeekGeneration: number, nextSeekGeneration: number): boolean {
  return previousSeekGeneration !== nextSeekGeneration || (previousTime !== null && (nextTime < previousTime || nextTime - previousTime > 1));
}
export function wheelLabelsNeedRefresh(playing: boolean, now: number, lastUpdate: number, generation: number, previousGeneration: number): boolean {
  return !playing || now - lastUpdate >= 100 || generation !== previousGeneration;
}
/**
 * `groundLift`: car group height above the recorded position, metres, for a track drawn at recorded height.
 * Installed AC EVO/F1/Forza bodies place their wheels from game geometry; catalogue models centre their wheels on
 * the frame, so they rise by their tyre radius. See `carLift` for roads drawn at their own height.
 */
type Slot = { body: CarBodyInstance | null; generation: number; wheels: WheelResource[]; springs: SuspensionSpringResource[]; drivetrain: DrivetrainResource | null; wheelInfo: WheelInfoState | null; config: AnalysisWheelConfig | null; groundLift: number };
/** Zero heave: a reading without four-wheel travel leaves the body at rest. */
const NO_HEAVE: readonly number[] = [0, 0, 0, 0];
type ReplayLap = ReplaySession["a"];
/** Opponent laps carry no telemetry of their own height. */
const isOpponentLap = (lap: ReplayLap) => "opponentLapId" in lap.replay;
/** Whether a lap's own recorded height is the track's reference: every AC EVO lap, otherwise non-opponent laps. */
export const hasOwnHeight = (gameId: string, lap: ReplayLap) => gameId === "ac-evo" || !isOpponentLap(lap);
type TrailHead = SemanticAnalysisFrame & { values: Record<string, unknown> };
/**
 * `base*` is the unlifted road position; `nx`/`nz` the horizontal path normal; `side` (-1, 0, 1) shifts a pedal
 * channel beside its partner along that normal; `lift` is the 0–1 input amplitude raised above `baseY`.
 */
type FocusRenderPoint = {
  x: number; y: number; z: number; baseX: number; baseY: number; baseZ: number;
  nx: number; nz: number; side: number; lift: number; color: THREE.ColorRepresentation;
};
type FocusNativePoint = { x: number; y: number; z: number; distance: number };
type FocusLaneSource = FocusRenderPoint & TimedFocusPoint & Pick<FocusCenterPoint, "tx" | "tz"> & { nativeX: number; nativeY: number; nativeZ: number };
/** The point `fraction` of the way from `from` to `to`, holding input amplitude `lift`. */
function pointBetween<T extends FocusRenderPoint>(from: T, to: T, fraction: number, lift: number): T {
  const point: Record<string, unknown> = { ...from };
  for (const key of Object.keys(from) as (keyof T & string)[]) {
    const start = from[key], end = to[key];
    if (typeof start === "number" && typeof end === "number") point[key] = start + (end - start) * fraction;
  }
  return { ...point, side: from.side, lift } as T;
}
export type CarModelMode = "solid" | "wire" | "hidden";
export type EvoSceneState = "loading" | "ready" | ReplaySceneryFailure;
type ActiveEvoScene = {
  abort: AbortController;
  style: VenueStyle;
  stream?: VenueStream;
  roadVisible: boolean;
  baseReady: boolean;
  startedAt: number;
  metrics: { payloadBytes: number; geometryMs: number };
  sceneryMeasured: boolean;
  state: EvoSceneState;
  onState: (state: EvoSceneState) => void;
};
const f1InstalledCarPath = `${sceneApis["f1-2025"]}/car.glb`;
type CarModel = CarModelEnrichment & { hasModel: boolean };

async function loadInstalledCarBody(model: CarModel, modelPath: string, mode: CarModelMode): Promise<{ body: CarBodyInstance; model: CarModel } | undefined> {
  const installed = { ...model, modelPath };
  let body: CarBodyInstance | undefined;
  try {
    body = await createCarBody(installed, mode, 0, true, { prealignedBody: true });
    const dimensions: Partial<Pick<CarModel, "halfWheelbase" | "halfFrontTrack" | "halfRearTrack" | "bodyLength" |
      "wheelCenters" | "frontTireRadius" | "rearTireRadius" | "frontTireWidth" | "rearTireWidth">> | undefined =
      body.root.children[0]?.userData.installedChassis;
    const { halfWheelbase, halfFrontTrack, halfRearTrack, bodyLength } = dimensions ?? {};
    const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
    if (!positive(halfWheelbase) || !positive(halfFrontTrack) || !positive(halfRearTrack) || !positive(bodyLength)) {
      throw new Error("Invalid installed chassis dimensions");
    }
    const centers = dimensions?.wheelCenters;
    return {
      body,
      model: {
        ...installed, halfWheelbase, halfFrontTrack, halfRearTrack, bodyLength,
        wheelCenters: Array.isArray(centers) && centers.length === 4 && centers.every(point =>
          Array.isArray(point) && point.length === 3 && point.every(Number.isFinite)) ? centers : undefined,
        frontTireRadius: positive(dimensions?.frontTireRadius) ? dimensions.frontTireRadius : installed.frontTireRadius,
        rearTireRadius: positive(dimensions?.rearTireRadius) ? dimensions.rearTireRadius : installed.rearTireRadius,
        frontTireWidth: positive(dimensions?.frontTireWidth) ? dimensions.frontTireWidth : installed.frontTireWidth,
        rearTireWidth: positive(dimensions?.rearTireWidth) ? dimensions.rearTireWidth : installed.rearTireWidth,
      },
    };
  } catch {
    body?.dispose();
    return undefined;
  }
}
// The decoder centers the body between the axle bones and exports in car-local meters.
const f1InstalledCarAxles = { halfWheelbase: 1.79936, halfFrontTrack: 0.804, halfRearTrack: 0.7691 };
const SCHEMATIC_LINE_WIDTH = 1.5;
/** Close-up pedal line width in pixels; two lines sit side by side, so they stay thinner than the shared input overlay. */
const INPUT_LINE_WIDTH = 3;
const SCHEMATIC_LANE_OFFSET = 3;
/** Input amplitude height per metre of camera distance: low in close-up, taller when zoomed out. */
const INPUT_LIFT_PER_CAMERA_METRE = 0.04;
/** Pedal channels drawn as separate, unconnected lines on either side of the driving line. */
const INPUT_CHANNELS = [
  { id: "inputs.accel", token: "--ch-throttle", side: -1 },
  { id: "inputs.brake", token: "--ch-brake", side: 1 },
] as const;
type PedalChannel = (typeof INPUT_CHANNELS)[number];
/** Which pedal a sample shows in the driving line's colour counts; the brake wins when both are pressed. */
function pressedPedal(values: SpectateSample["values"]): "brake" | "throttle" | "neutral" {
  const brake = values["inputs.brake"], throttle = values["inputs.accel"];
  if (typeof brake === "number" && Number.isFinite(brake) && controlInputPercent(brake) > 0) return "brake";
  return typeof throttle === "number" && Number.isFinite(throttle) && controlInputPercent(throttle) > 0 ? "throttle" : "neutral";
}
/** Ends a run with `to` at input amplitude `next`, stepping through the readings held between its last point and `to`. */
function pushHeldSteps<T extends FocusRenderPoint>(run: T[], from: T, to: T, held: readonly number[], next: number) {
  let level = from.lift;
  for (let j = 1; j < held.length; j++) {
    if (held[j] === level) continue;
    run.push(pointBetween(from, to, j / held.length, level), pointBetween(from, to, j / held.length, held[j]!));
    level = held[j]!;
  }
  if (next !== level) run.push({ ...to, lift: level });
  run.push(to);
}
/** Whether two samples belong to one unbroken stretch of driving. */
function continuesRun(prior: SpectateSample, sample: SpectateSample, maximumGap: number | undefined): boolean {
  return prior.run === sample.run && sample.time >= prior.time && !hasTelemetryGap(prior.time, sample.time, maximumGap);
}
const linkedPrior = (prior: SpectateSample | null, sample: SpectateSample, maximumGap: number | undefined) =>
  prior && continuesRun(prior, sample, maximumGap) ? prior : null;
/** Every reading of a sample's instant, oldest first. */
const inputReadings = (sample: SpectateSample) => sample.inputTicks ?? [sample.values];
/** Keeps a lane point for a sample that did not move along the lane. */
function holdLanePoint(point: FocusLaneSource, center: FocusCenterPoint, sample: SpectateSample, native: FocusNativePoint) {
  point.tx = center.tx; point.tz = center.tz;
  point.endTime = sample.time;
  point.endDistance = native.distance;
}
/** Horizontal path normal per point; coincident points (sample-and-hold steps) share the normal of their surroundings. */
function assignPathNormals(run: FocusRenderPoint[]): FocusRenderPoint[] {
  for (let i = 0; i < run.length; i++) {
    const point = run[i]!;
    let previous = i, next = i;
    while (previous > 0 && run[previous]!.baseX === point.baseX && run[previous]!.baseZ === point.baseZ) previous--;
    while (next < run.length - 1 && run[next]!.baseX === point.baseX && run[next]!.baseZ === point.baseZ) next++;
    const dx = run[next]!.baseX - run[previous]!.baseX, dz = run[next]!.baseZ - run[previous]!.baseZ, length = Math.hypot(dx, dz) || 1;
    point.nx = dz / length; point.nz = -dx / length;
  }
  return run;
}
const SCHEMATIC_TRACK_WIDTH = 3;
/** Scene radians: road attitude for the car group (wheels), chassis attitude for the body on its springs. */
interface CarAttitude {
  roadPitch: number;
  roadRoll: number;
  chassis: { pitch: number; roll: number };
}

interface SpectateRendererSurface {
  canvas: OffscreenCanvas;
  orbitElement: NonNullable<ConstructorParameters<typeof OrbitControls>[1]>;
  publishDataset(changed: Record<string, string>): void;
  publishMeasure(measure: PerformanceMeasure): void;
}

export type SpectateRendererController = Pick<SpectateController, "subscribe" | "getSnapshot" | "getFrameSnapshot" | "pause" | "play"> & {
  seekFrame(...args: Parameters<SpectateController["seekFrame"]>): void | Promise<void>;
};

type FrameRequest = {
  index: number;
  seeking: boolean;
  targetTime: number | null;
  seekGeneration?: number;
  resolve(): void;
  reject(error: Error): void;
};

type FullTrailCache = { samples: readonly SpectateSample[]; elevations: readonly number[] | null; contactDrop: number; trail: TireTrailResource };
export type TireTrailMode = "off" | "short" | "full";

const sideDatasetKeys = (side: "a" | "b") => ({
  x: `${side}X`, z: `${side}Z`, yaw: `${side}Yaw`,
  renderedPathWorldY: `${side}RenderedPathWorldY`, estimatedRacingLineVisible: `${side}EstimatedRacingLineVisible`,
  wheelVisibleCount: `${side}WheelVisibleCount`, chassisVisible: `${side}ChassisVisible`, suspensionVisibleCount: `${side}SuspensionVisibleCount`,
  bodyHeave: `${side}BodyHeave`, bodyRoll: `${side}BodyRoll`, bodyPitch: `${side}BodyPitch`,
  tireInfoVisibleCount: `${side}TireInfoVisibleCount`, markerScreenX: `${side}MarkerScreenX`, markerScreenY: `${side}MarkerScreenY`,
});
const SIDE_DATASET_KEYS = [sideDatasetKeys("a"), sideDatasetKeys("b")] as const;

/** Owns one renderer and shared world; each car has independent model lifecycle. */
export class SpectateSceneRuntime {
  private readonly canvas: { clientHeight: number; dataset: Record<string, string> };
  private pendingDataset: Record<string, string> | null = null;
  private datasetFlushScheduled = false;
  private renderer: WebGPURenderer;
  private scene = new THREE.Scene();
  private readonly hemisphereLight = new THREE.HemisphereLight(undefined, undefined, 2);
  private readonly directionalLight = new THREE.DirectionalLight(undefined, 2);
  private readonly skyBackdrop = new THREE.Color();
  private readonly sky = venueSky(this.skyBackdrop);
  private readonly overlayWindow = new ClippingGroup();
  private camera = new THREE.PerspectiveCamera(SCENE_PRESENTATION.fov, 1, 0.05, 50000);
  private controls: OrbitControls;
  private hidden = false;
  private edgePool: RibbonPool = createRibbonPool({ depthTest: false, opacity: SCENE_PRESENTATION.trackOpacity });
  private gatePool: RibbonPool = createRibbonPool({ depthTest: false, opacity: 1 });
  private gateRuns: RibbonRun[] = [];
  private venueRoutes: readonly VenueRoute[] | null = null;
  private racingLinePoints = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 12), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false }), 1);
  private estimatedLines: [THREE.LineSegments<THREE.BufferGeometry, THREE.LineDashedMaterial>, THREE.LineSegments<THREE.BufferGeometry, THREE.LineDashedMaterial>] = [
    new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ depthTest: false, depthWrite: false, dashSize: 1.5, gapSize: 1 })),
    new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineDashedMaterial({ depthTest: false, depthWrite: false, dashSize: 1.5, gapSize: 1 })),
  ];
  private estimatedLineCounts: [number, number] = [0, 0];
  private racingLinePositions: number[] = [];
  private dotTransform = new THREE.Object3D();
  private dotView = new THREE.Vector3();
  private dotOffset = new THREE.Vector3();
  /** Inputs focus with walls on draws lifted pedal lines over walls; off keeps the flat input-coloured line. */
  private inputWall = true;
  setInputWall(enabled: boolean) {
    if (this.inputWall === enabled) return;
    this.inputWall = enabled;
    if (this.outlineSource !== undefined) this.rebuildLines();
    this.wake();
  }
  private racingLine = false;
  setRacingLine(enabled: boolean) {
    this.racingLine = enabled;
    this.wake();
  }
  private personalLineEnabled = false;
  private personalLineScene: PersonalLineScene | null = null;
  private personalLineMesh = new THREE.InstancedMesh(new THREE.CircleGeometry(1, 12), new THREE.MeshBasicMaterial({ transparent: true, depthTest: false, depthWrite: false }), 1);
  private personalLinePositions: number[] = [];
  private personalLinePhases: number[] = [];
  private personalLineSpecialPositions: number[] = [];
  private personalLineSpecials: PersonalLineSpecial[] = [];
  private personalLineMarkers: PlacedPersonalMarker[] = [];
  private personalLineCarIndex = -1;
  private personalBanners: PersonalBannerSlot[] = [this.createPersonalBanner(BANNER_STEM), this.createPersonalBanner(BANNER_STEM + BANNER_STACK)];
  setPersonalLine(enabled: boolean) {
    this.personalLineEnabled = enabled;
  }
  setPersonalLineScene(scene: PersonalLineScene | null) {
    this.personalLineScene = scene;
    this.rebuildPersonalLine();
  }
  private nearestElevations(points: readonly (readonly [number, number])[]): number[] {
    const samples = this.pair.a.samples;
    const step = Math.max(1, Math.ceil(samples.length / ELEVATION_SAMPLE_LIMIT));
    const reference: { x: number; y: number; z: number }[] = [];
    for (let i = 0; i < samples.length; i += step) {
      const position = spectateSamplePosition(samples[i]!);
      if (position) reference.push(position);
    }
    return points.map(([x, z]) => {
      let best = this.origin.y, bestDistance = Infinity;
      for (const position of reference) {
        const distance = (position.x - x) ** 2 + (position.z - z) ** 2;
        if (distance < bestDistance) { bestDistance = distance; best = position.y; }
      }
      return best;
    });
  }
  private placeLinePoints(scene: PersonalLineScene, data: PersonalLineData) {
    const { points, phase } = scene.line;
    const elevations = this.nearestElevations(points);
    for (let i = 0; i < points.length; i++) {
      const [x, z] = points[i]!;
      data.positions.push(x - this.origin.x, elevations[i]! - this.origin.y + PERSONAL_LINE_LIFT, z - this.origin.z);
      data.phases.push(PERSONAL_PHASE_INDEX[phase[i]!]);
    }
  }
  private placeMarkers(scene: PersonalLineScene, data: PersonalLineData) {
    const { positions, specialPositions, specials, markers } = data;
    for (const marker of scene.markers) {
      const index = nearestLineIndex(scene.line.distance, marker.at);
      if (index < 0) continue;
      const offset = specialPositions.length;
      specials.push({ offset, scale: MARKER_RING_SCALE, color: MARKER_RING_COLOR }, { offset, scale: MARKER_SCALE, color: MARKER_COLORS[marker.kind] });
      specialPositions.push(positions[index * 3]!, positions[index * 3 + 1]!, positions[index * 3 + 2]!);
      markers.push({ ...marker, index, position: new THREE.Vector3().fromArray(positions, index * 3) });
      if (marker.kind === "brake") data.brakeMarkers++; else if (marker.kind === "throttle") data.throttleMarkers++;
    }
    markers.sort((a, b) => a.index - b.index);
  }
  private placeExcursionFrames(excursion: PersonalLineScene["excursions"][number], data: PersonalLineData): boolean {
    const scale = excursion.maxWheelsOut === 4 ? EXCURSION_FULL_SCALE : EXCURSION_PARTIAL_SCALE;
    let drawn = false;
    for (let frame = excursion.startFrame; frame <= excursion.endFrame; frame++) {
      const pose = lapFramePose(this.pair.a, frame);
      if (!pose) continue;
      data.specials.push({ offset: data.specialPositions.length, scale, color: EXCURSION_COLOR });
      data.specialPositions.push(pose.x - this.origin.x, pose.y - this.origin.y + PERSONAL_LINE_LIFT, pose.z - this.origin.z);
      drawn = true;
    }
    return drawn;
  }
  private buildPersonalLineData(scene: PersonalLineScene | null): PersonalLineData {
    const data: PersonalLineData = { positions: [], phases: [], specialPositions: [], specials: [], markers: [], brakeMarkers: 0, throttleMarkers: 0, excursionSegments: 0 };
    if (!scene) return data;
    this.placeLinePoints(scene, data);
    this.placeMarkers(scene, data);
    for (const excursion of scene.excursions) {
      if (excursion.maxWheelsOut >= 2 && this.placeExcursionFrames(excursion, data)) data.excursionSegments++;
    }
    return data;
  }
  private rebuildPersonalLine() {
    const { positions, phases, specialPositions, specials, markers, brakeMarkers, throttleMarkers, excursionSegments } = this.buildPersonalLineData(this.personalLineEnabled ? this.personalLineScene : null);
    this.personalLinePositions = positions;
    this.personalLinePhases = phases;
    this.personalLineSpecialPositions = specialPositions;
    this.personalLineSpecials = specials;
    this.personalLineMarkers = markers;
    this.personalLineCarIndex = -1;
    for (const slot of this.personalBanners) {
      slot.marker = null;
      slot.sprite.visible = false;
      if (!slot.sprite.parent) this.overlayWindow.add(slot.sprite);
    }
    const previous = this.personalLineMesh;
    previous.removeFromParent();
    previous.dispose();
    const capacity = phases.length + specials.length;
    this.personalLineMesh = new THREE.InstancedMesh(previous.geometry, previous.material, Math.max(1, capacity));
    this.personalLineMesh.count = capacity;
    this.personalLineMesh.frustumCulled = false;
    this.personalLineMesh.visible = false;
    this.overlayWindow.add(this.personalLineMesh);
    this.canvas.dataset.personalLinePoints = String(phases.length);
    this.canvas.dataset.personalLineBrakeMarkers = String(brakeMarkers);
    this.canvas.dataset.personalLineThrottleMarkers = String(throttleMarkers);
    this.canvas.dataset.personalLineBanner = "";
    this.canvas.dataset.excursionSegments = String(excursionSegments);
    this.wake();
  }
  private updatePersonalLine(nativeViewVisible: boolean) {
    if (!this.personalLineEnabled) {
      if (this.personalLineMesh) this.personalLineMesh.visible = false;
      this.hidePersonalBanner();
      return;
    }
    const mesh = this.personalLineMesh;
    const lineCount = this.personalLinePhases.length;
    mesh.visible = nativeViewVisible && lineCount + this.personalLineSpecials.length > 0;
    if (!mesh.visible) {
      this.hidePersonalBanner();
      return;
    }
    this.dotView.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
    this.dotTransform.quaternion.copy(this.camera.quaternion);
    const pixelScale = 4 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) / Math.max(1, this.canvas.clientHeight);
    const stride = Math.max(1, Math.ceil(this.sphericalScratch.radius * pixelScale * 4 / 3));
    let index = 0;
    const place = (positions: readonly number[], offset: number, multiplier: number, tint: THREE.Color) => {
      this.dotTransform.position.fromArray(positions, offset);
      const depth = this.dotOffset.copy(this.dotTransform.position).sub(this.camera.position).dot(this.dotView);
      this.dotTransform.scale.setScalar(depth > this.camera.near ? depth * pixelScale * multiplier : 0);
      this.dotTransform.updateMatrix();
      mesh.setMatrixAt(index, this.dotTransform.matrix);
      mesh.setColorAt(index, tint);
      index++;
    };
    for (let i = 0; i < lineCount; i += stride) place(this.personalLinePositions, i * 3, 1, PERSONAL_PHASE_COLORS[this.personalLinePhases[i]!]!);
    for (const special of this.personalLineSpecials) place(this.personalLineSpecialPositions, special.offset, special.scale, special.color);
    mesh.count = index;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.updatePersonalBanner();
  }
  private nearestPersonalLineIndex(position: THREE.Vector3): number {
    const positions = this.personalLinePositions;
    const count = positions.length / 3;
    let best = -1, bestDistance = Infinity;
    const scan = (from: number, to: number) => {
      for (let k = from; k <= to; k++) {
        const i = ((k % count) + count) % count;
        const distance = (positions[i * 3]! - position.x) ** 2 + (positions[i * 3 + 2]! - position.z) ** 2;
        if (distance < bestDistance) { bestDistance = distance; best = i; }
      }
    };
    const hint = this.personalLineCarIndex;
    if (hint < 0) scan(0, count - 1);
    else {
      scan(hint - CAR_SEARCH_WINDOW, hint + CAR_SEARCH_WINDOW);
      if (bestDistance > CAR_RESCAN_DISTANCE ** 2) scan(0, count - 1);
    }
    this.personalLineCarIndex = best;
    return best;
  }
  private hidePersonalBanner() {
    for (const slot of this.personalBanners ?? []) slot.sprite.visible = false;
    this.canvas.dataset.personalLineBanner = "";
  }
  /** The next brake or throttle marker ahead of the car; a throttle-on marker also shows the full-throttle marker after it. */
  private updatePersonalBanner() {
    const car = this.groups[0];
    const markers = this.personalLineMarkers;
    if (!markers.length || !car.visible) {
      this.hidePersonalBanner();
      return;
    }
    const carIndex = this.nearestPersonalLineIndex(car.position);
    const first = Math.max(0, markers.findIndex((marker) => marker.index > carIndex));
    const next = markers[first]!;
    const after = markers[(first + 1) % markers.length]!;
    const shown = next.kind === "throttle-on" && after.kind === "throttle" && after !== next ? [next, after] : [next];
    let kind = "";
    this.personalBanners.forEach((slot, i) => {
      const marker = shown[i];
      slot.sprite.visible = marker !== undefined && this.showPersonalBanner(slot, marker);
      if (slot.sprite.visible && !kind) kind = marker!.kind;
    });
    this.canvas.dataset.personalLineBanner = kind;
  }
  private showPersonalBanner(slot: PersonalBannerSlot, marker: PlacedPersonalMarker): boolean {
    const depth = this.dotOffset.copy(marker.position).sub(this.camera.position).dot(this.dotView);
    if (depth <= this.camera.near) return false;
    const screen = this.positionScratch.copy(marker.position).project(this.camera);
    const left = slot.left ? screen.x > 0.1 : screen.x > 0.3;
    if (marker !== slot.marker || left !== slot.left) {
      slot.marker = marker;
      slot.left = left;
      this.paintPersonalBanner(slot);
    }
    const worldPerPixel = depth * 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) / Math.max(1, this.canvas.clientHeight);
    const { sprite, layout } = slot;
    sprite.position.copy(marker.position);
    sprite.scale.set(layout.width * worldPerPixel, layout.height * worldPerPixel, 1);
    sprite.center.set(layout.anchorX / layout.width, layout.anchorY / layout.height);
    return true;
  }
  private createPersonalBanner(stem: number): PersonalBannerSlot {
    const texture = new THREE.CanvasTexture(new OffscreenCanvas(1, 1));
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false }));
    sprite.renderOrder = 3;
    sprite.frustumCulled = false;
    sprite.visible = false;
    return { sprite, stem, marker: null, left: false, layout: { width: 1, height: 1, anchorX: 0, anchorY: 0 } };
  }
  private paintPersonalBanner(slot: PersonalBannerSlot) {
    const marker = slot.marker!;
    const canvas = new OffscreenCanvas(1, 1);
    const context = canvas.getContext("2d")!;
    const accent = MARKER_ACCENTS[marker.kind];
    const { heading, value, detail } = marker.banner;
    const fonts: BannerFonts = {
      heading: resolveCssFont("500 11px var(--font-mono)"),
      value: resolveCssFont("500 18px var(--font-mono)"),
      detail: resolveCssFont("400 12px var(--font-sans)"),
    };
    const textWidth = Math.max(measureBannerText(context, fonts.heading, heading, "2px"), measureBannerText(context, fonts.value, value), detail ? measureBannerText(context, fonts.detail, detail) : 0);
    const geometry = bannerGeometry(textWidth, Boolean(detail), slot.left, slot.stem);
    canvas.width = Math.ceil(geometry.width * BANNER_TEXTURE_SCALE);
    canvas.height = Math.ceil(geometry.height * BANNER_TEXTURE_SCALE);
    context.setTransform(BANNER_TEXTURE_SCALE, 0, 0, BANNER_TEXTURE_SCALE, 0, 0);
    context.clearRect(0, 0, geometry.width, geometry.height);
    drawBannerBox(context, geometry, accent);
    drawBannerText(context, geometry, marker.banner, fonts, accent);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = slot.sprite.material;
    material.map?.dispose();
    material.map = texture;
    slot.layout = { width: geometry.width, height: geometry.height, anchorX: geometry.stemX, anchorY: geometry.height - geometry.dotY };
  }
  private linePools: [RibbonPool, RibbonPool] = [createRibbonPool({ depthTest: false, opacity: SCENE_PRESENTATION.inputOpacity }), createRibbonPool({ depthTest: false, opacity: SCENE_PRESENTATION.inputOpacity })];
  private centerLinePool: RibbonPool = createRibbonPool({ depthTest: false, opacity: 1 });
  private schematicLinePools: [RibbonPool, RibbonPool] = [createRibbonPool({ depthTest: false, opacity: 1 }), createRibbonPool({ depthTest: false, opacity: 1 })];
  private inputWalls: [InputWall, InputWall] = [createInputWall(), createInputWall()];
  private edgeRuns: RibbonRun[] = [];
  private calibratedTrackGeometry!: TrackGeometry;
  private venueTrackGeometry: TrackGeometry | null = null;
  private visibleTrackGeometry: TrackGeometry | null = null;
  private lapElevations: [number[], number[]] = [[], []];
  private motionElevations: [number[] | null, number[] | null] = [null, null];
  private lineRuns: [FocusRenderPoint[][], FocusRenderPoint[][]] = [[], []];
  /** Inputs focus draws throttle and brake as their own lifted lines instead of one coloured line. */
  private channelMode = false;
  private channelLineRuns: [FocusRenderPoint[][], FocusRenderPoint[][]] = [[], []];
  private channelLaneSources: [FocusLaneSource[][], FocusLaneSource[][]] = [[], []];
  private channelLaneRuns: [(FocusRenderPoint & TimedFocusPoint)[][], (FocusRenderPoint & TimedFocusPoint)[][]] = [[], []];
  /** Layout last written into {@link channelLineRuns}; NaN forces a rewrite. */
  private recordedLift = Number.NaN;
  private recordedSide = Number.NaN;
  private focusCenterPoints: [(FocusCenterPoint | null)[], (FocusCenterPoint | null)[]] = [[], []];
  private focusNativePoints: [FocusNativePoint[], FocusNativePoint[]] = [[], []];
  private laneHasProgress: [boolean, boolean] = [false, false];
  private pairFitRadius = 0;
  private centerLineRuns: RibbonRun[] = [];
  private projectedLaneSources: [FocusLaneSource[][], FocusLaneSource[][]] = [[], []];
  private schematicLaneRuns: [(FocusRenderPoint & TimedFocusPoint)[][], (FocusRenderPoint & TimedFocusPoint)[][]] = [[], []];
  private focusLaneAvailable = false;
  /** Edges carry the game's own heights, so the drawn road includes banking. */
  private nativeEdgeHeights = false;
  private schematicLinesActive = false;
  private focus: SpectateFocus | null = null;
  private field: ReplayFieldCars | null = null;
  setField(update: FieldUpdate | null) {
    if (this.disposed) return;
    if (this.field && this.field.lapCount !== update?.lapCount) {
      this.scene.remove(this.field.mesh);
      this.field.dispose();
      this.field = null;
      this.canvas.dataset.fieldCarCount = "";
    }
    if (update?.lapCount) {
      if (!this.field) {
        this.field = new ReplayFieldCars(update.lapCount, this.pair.a, color("--app-text-muted"));
        this.scene.add(this.field.mesh);
      }
      this.field.setWindows(update.windows);
    }
    this.wake();
  }
  updateTelemetry(pair: ReplaySession) {
    this.pair = pair;
    this.field?.setLap(pair.a);
    if (this.focus) this.focus = buildSpectateFocus(pair, this.focus.mode);
    if (this.outlineSource !== undefined) this.rebuildTrackGeometry();
    else this.wake();
  }
  setFocus(focus: SpectateFocus) {
    this.focus = focus;
    this.canvas.dataset.focusMode = focus.mode;
    if (this.outlineSource !== undefined) this.rebuildLines();
    this.wake();
  }
  private groups: [THREE.Group, THREE.Group] = [new THREE.Group(), new THREE.Group()];
  private markers: [THREE.Sprite, THREE.Sprite];
  private tireTrailMode: TireTrailMode = "off";
  private trails: [TireTrailResource | null, TireTrailResource | null] = [null, null];
  private fullTrails: [FullTrailCache | null, FullTrailCache | null] = [null, null];
  private trailFrames: [SemanticAnalysisFrame[], SemanticAnalysisFrame[]] = [[], []];
  private trailHeads: [TrailHead, TrailHead] = [
    { values: {}, states: {}, freshness: {} },
    { values: {}, states: {}, freshness: {} },
  ];
  setTireTrailMode(mode: TireTrailMode) {
    this.tireTrailMode = mode;
    this.wake();
  }
  private modelLengths: [number, number] = [0, 0];
  private modelBoundsScratch = new THREE.Box3();
  private springBodyScratch = new THREE.Vector3();
  private springWheelScratch = new THREE.Vector3();
  private heaveScratch: [number[], number[]] = [[0, 0, 0, 0], [0, 0, 0, 0]];
  private suspensions: [LapSuspension | null, LapSuspension | null] = [null, null];
  private attitudeScratch: [CarAttitude, CarAttitude] = [
    { roadPitch: 0, roadRoll: 0, chassis: { pitch: 0, roll: 0 } },
    { roadPitch: 0, roadRoll: 0, chassis: { pitch: 0, roll: 0 } },
  ];
  private slots: [Slot, Slot] = [
    { body: null, generation: 0, wheels: [], springs: [], drivetrain: null, wheelInfo: null, config: null, groundLift: 0 },
    { body: null, generation: 0, wheels: [], springs: [], drivetrain: null, wheelInfo: null, config: null, groundLift: 0 },
  ];
  private evoSceneRoot = new THREE.Group();
  private readonly venuePassHidden: THREE.Object3D[] = [];
  private readonly revealPoints: [{ x: number; y: number; z: number }, { x: number; y: number; z: number }] = [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }];
  private readonly revealTargets: { x: number; y: number; z: number }[] = [];
  private evoScene: ActiveEvoScene | null = null;
  private venueLines: VenueLines | null = null;
  private raf = 0;
  private pendingFrames: FrameRequest[] = [];
  private resumePlaybackAfterFrames = false;
  private frameError: Error | null = null;
  private captureTarget: THREE.RenderTarget | null = null;
  private captureFramePinned = false;
  private readonly captureReads = new Map<Promise<unknown>, THREE.RenderTarget>();
  private captureCanvas: OffscreenCanvas | null = null;
  private captureImageData: ImageData | null = null;
  private lastWheelUpdate: number | null = null;
  private dirty = true;
  private interactionPending = false;
  private disposed = false;
  private initialized = false;
  private lastRender = 0;
  private pendingWidth = 0;
  private pendingHeight = 0;
  private pixelRatio = 1;
  private resizePending = false;
  private unsubscribe: () => void;
  private controllerChanged = () => {
    this.dirty = true;
    this.scheduleFrame();
  };
  private error: (message: string) => void;
  private ready: (ready: boolean) => void;
  private pair: ReplaySession;
  private controller: SpectateRendererController;
  private genericModels: [boolean, boolean] = [false, false];
  private installedF1CarUnavailable = false;
  private origin = new THREE.Vector3();
  private fitRadius = 120;
  private settleFrames = 0;
  private directionLock = false;
  /** Car heading the locked camera orbit was last aligned to; null re-anchors on the next frame. */
  private lockHeading: number | null = null;
  private carModelMode: CarModelMode = "solid";
  private tireInfo = false;
  private tireInfoOptions: TireInfoOptions | null = null;
  private tireInfoGeneration = 0;
  setTireInfo(enabled: boolean, options: TireInfoOptions) {
    this.tireInfo = enabled;
    this.tireInfoOptions = options;
    this.tireInfoGeneration++;
    this.wake();
  }
  setDirectionLock(enabled: boolean) {
    if (enabled && !this.directionLock) {
      this.lockHeading = null;
      this.deltaScratch.copy(this.camera.position).sub(this.controls.target);
      this.sphericalScratch.setFromVector3(this.deltaScratch);
      if (this.sphericalScratch.phi < OVERHEAD_CAMERA_PHI) {
        // Overhead has no meaningful orbit angle: start behind the car, then keep whatever the user orbits to.
        const snapshot = this.controller.getSnapshot(), pose = snapshot.a?.pose ?? snapshot.b?.pose;
        this.sphericalScratch.phi = CHASE_CAMERA_PHI;
        if (pose) this.sphericalScratch.theta = pose.yaw + Math.PI;
        this.camera.position.setFromSpherical(this.sphericalScratch).add(this.controls.target);
        this.camera.lookAt(this.controls.target);
        this.controls.update();
      }
    }
    this.directionLock = enabled;
    this.wake();
  }
  setCarModelMode(mode: CarModelMode) {
    if (mode === this.carModelMode) {
      this.canvas.dataset.carModelMode = mode;
      return;
    }
    this.carModelMode = mode;
    this.canvas.dataset.carModelMode = mode;
    if (mode === "hidden" || !this.initialized) {
      this.wake();
      return;
    }
    const generation = this.initGeneration;
    const loads = [this.loadCar(0)];
    if (this.pair.b) loads.push(this.loadCar(1));
    void Promise.allSettled(loads).then((results) => {
      if (this.disposed || generation !== this.initGeneration) return;
      const failed = results.map((result, index) => {
        if (result.status !== "rejected") return false;
        this.groups[index]!.visible = false;
        return true;
      });
      if (failed.some(Boolean)) this.error("scene.model-unavailable");
      this.wake();
    });
  }
  private targetScratch = new THREE.Vector3();
  private deltaScratch = new THREE.Vector3();
  private separationScratch = new THREE.Vector3();
  private quaternionScratch = new THREE.Quaternion();
  private sphericalScratch = new THREE.Spherical();
  private centerScratch = new THREE.Vector3();
  private laneRight = new THREE.Vector3();
  private laneUp = new THREE.Vector3();
  private laneOffset = new THREE.Vector3();
  private sizeScratch = new THREE.Vector3();
  private positionScratch = new THREE.Vector3();
  private zoomIndicator: (position: number, available: boolean) => void;
  private lastZoomIndicatorPosition = -1;
  private lastZoomIndicatorAvailable = false;
  private fpsCap: number;
  private forceWebGL: boolean;
  private readonly resources: ReplayModelResources;
  private drawing = false;
  private readonly onTrackRacingLine?: (available: boolean, spread: RaceLineSpread | null) => void;
  private readonly surface: SpectateRendererSurface;
  constructor(surface: SpectateRendererSurface, pair: ReplaySession, controller: SpectateRendererController, onReady: (ready: boolean) => void, onError: (message: string) => void, zoomIndicator: (position: number, available: boolean) => void, forceWebGL = false, fpsCap = 30, resources: ReplayModelResources, onTrackRacingLine?: (available: boolean, spread: RaceLineSpread | null) => void) {
    this.surface = surface;
    this.onTrackRacingLine = onTrackRacingLine;
    this.resources = resources;
    this.fpsCap = Number.isFinite(fpsCap) && fpsCap > 0 ? fpsCap : 30;
    this.forceWebGL = forceWebGL;
    this.pair = pair;
    this.controller = controller;
    this.ready = (ready) => { this.flushDataset(); onReady(ready); };
    this.zoomIndicator = zoomIndicator;
    this.error = (message) => { this.flushDataset(); onError(message); };
    const initial = controller.getSnapshot();
    const initialPoses = [initial.a?.pose, initial.b?.pose].filter((pose): pose is SpectatePose => !!pose);
    if (initialPoses.length)
      this.origin.set(
        (initialPoses.reduce((sum, pose) => sum + pose.x, 0) / initialPoses.length),
        initialPoses.reduce((sum, pose) => sum + pose.y, 0) / initialPoses.length,
        initialPoses.reduce((sum, pose) => sum + pose.z, 0) / initialPoses.length,
      );
    this.evoSceneRoot.position.copy(this.origin).negate();
    // F1 ERP world X already matches the replay's reflected UDP X.
    this.evoSceneRoot.visible = false;
    this.canvas = { clientHeight: surface.canvas.height, dataset: this.createCanvasDataset() };
    this.canvas.dataset.evoSceneVisible = "false";
    this.renderer = this.createRenderer();
    this.updateLightColors();
    this.directionalLight.position.set(5, 12, 8);
    this.markers = [this.createPositionMarker(pair.b ? "A" : "", pair.b ? "--comparison-lap-a" : "--app-accent"), this.createPositionMarker("B", "--comparison-lap-b")];
    const workerFonts = (globalThis as typeof globalThis & { fonts?: FontFaceSet }).fonts;
    if (workerFonts?.status === "loading") void workerFonts.ready.then(() => {
      if (this.disposed) return;
      this.repaintMarkers();
      this.tireInfoGeneration++;
      this.wake();
    });
    // Depth testing is disabled: the backbone must paint before both focus lanes.
    // Camera-dependent transparent sorting otherwise covers either lane while zooming.
    this.centerLinePool.group.renderOrder = -1;
    this.overlayWindow.clippingPlanes = [
      new THREE.Plane(new THREE.Vector3(1, 0, 0)), new THREE.Plane(new THREE.Vector3(-1, 0, 0)),
      new THREE.Plane(new THREE.Vector3(0, 0, 1)), new THREE.Plane(new THREE.Vector3(0, 0, -1)),
    ];
    this.scene.add(this.hemisphereLight, this.directionalLight, this.evoSceneRoot, ...this.groups, ...this.markers, this.overlayWindow);
    this.overlayWindow.add(this.edgePool.group, this.gatePool.group, this.centerLinePool.group, ...this.inputWalls.map(wall => wall.mesh), ...this.linePools.map(pool => pool.group),
      ...this.schematicLinePools.map(pool => pool.group), this.racingLinePoints, ...this.estimatedLines);
    this.controls = new OrbitControls(this.camera, surface.orbitElement);
    this.controls.enableDamping = false;
    this.controls.enablePan = false;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 20000;
    this.controls.addEventListener("change", this.controlsChanged);
    this.unsubscribe = controller.subscribe(this.controllerChanged);
    void this.initialize();
  }
  private createCanvasDataset() {
    // Publish changed DOM attributes together; worker has no access to the placeholder canvas.
    return new Proxy<Record<string, string>>({}, {
      set: (dataset, key, value: string) => {
        if (typeof key !== "string" || dataset[key] === value) return true;
        dataset[key] = value;
        (this.pendingDataset ??= {})[key] = value;
        if (!this.datasetFlushScheduled) {
          this.datasetFlushScheduled = true;
          queueMicrotask(() => {
            this.datasetFlushScheduled = false;
            this.flushDataset();
          });
        }
        return true;
      },
    });
  }
  private flushDataset() {
    const changed = this.pendingDataset;
    this.pendingDataset = null;
    if (changed && !this.disposed) this.surface.publishDataset(changed);
  }
  resize(width: number, height: number, pixelRatio: number) {
    if (this.disposed || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    const ratio = Number.isFinite(pixelRatio) && pixelRatio > 0 ? Math.min(pixelRatio, 2) : 1;
    if (width === this.pendingWidth && height === this.pendingHeight && ratio === this.pixelRatio) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.canvas.clientHeight = Math.round(height);
    this.pendingHeight = height;
    this.pendingWidth = width;
    this.pixelRatio = ratio;
    this.resizePending = true;
    this.wake();
  }
  setVisible(visible: boolean) {
    if (this.disposed || this.hidden === !visible) return;
    this.hidden = !visible;
    if (visible) {
      this.wake();
    } else {
      this.lastWheelUpdate = null;
      this.cancelFrame();
    }
  }
  private updateLightColors() {
    this.hemisphereLight.color.set(color("--app-text"));
    this.hemisphereLight.groundColor.set(color("--app-surface"));
    this.directionalLight.color.copy(this.hemisphereLight.color);
    this.skyBackdrop.set(color("--app-bg"));
  }
  private repaintMarkers() {
    this.paintPositionMarker(this.markers[0].material.map!, this.pair.b ? "A" : "", this.pair.b ? "--comparison-lap-a" : "--app-accent");
    this.paintPositionMarker(this.markers[1].material.map!, "B", "--comparison-lap-b");
  }
  refreshTheme() {
    if (this.disposed) return;
    this.updateLightColors();
    this.repaintMarkers();
    for (const slot of this.personalBanners) if (slot.marker) this.paintPersonalBanner(slot);
    for (const slot of this.slots) slot.body?.refreshTheme();
    this.field?.mesh.material.color.set(color("--app-text-muted"));
    this.evoScene?.stream?.refreshTheme();
    this.tireInfoGeneration++;
    this.rebuildTrackGeometry();
  }
  private createRenderer() {
    const renderer = new WebGPURenderer({ canvas: this.surface.canvas, antialias: true, alpha: true, powerPreference: "high-performance", forceWebGL: this.forceWebGL });
    renderer.info.autoReset = false;
    return renderer;
  }
  startEvoScene(trackId: string, style: VenueStyle, request: SpectateSceneFetch, onState: ActiveEvoScene["onState"], preload?: ReplaySceneryPreload) {
    const source = venueSource(this.pair.gameId, trackId);
    if (this.disposed || !source) return;
    this.stopEvoScene();
    const active: ActiveEvoScene = {
      abort: new AbortController(), style, roadVisible: false, baseReady: false, state: "loading",
      onState: (state) => { this.flushDataset(); onState(state); },
      startedAt: performance.now(), metrics: { payloadBytes: 0, geometryMs: 0 }, sceneryMeasured: false,
    };
    this.evoScene = active;
    this.canvas.dataset.evoSceneVisible = "false";
    active.onState("loading");
    if (preload && "failure" in preload) {
      this.failEvoScene(preload.failure);
      return;
    }
    const { signal } = active.abort;
    const loading = preload ?? loadInstalledVenue(source, signal, request);
    void Promise.resolve(loading).then(({ venue, resourceBase }) => {
      signal.throwIfAborted();
      active.stream = streamVenue(this.evoSceneRoot, venue, {
        resourceBase,
        request,
        basePayload: preload?.base,
        metrics: active.metrics,
        // The laps' own paths keep terrain under them even where the venue names no track or route.
        drivenLines: (this.pair.b ? [this.pair.a, this.pair.b] : [this.pair.a]).map(lap => lap.samples.flatMap(sample => {
          const pose = spectateSamplePosition(sample);
          return pose ? [{ x: pose.x / this.evoSceneRoot.scale.x, z: pose.z }] : [];
        })),
        style,
        invalidate: () => {
          if (!this.drawing && active.roadVisible) this.controllerChanged();
        },
        onProgress: progress => this.onEvoSceneProgress(active, venue, progress),
      });
      this.controllerChanged();
    }).catch(error => {
      if (signal.aborted) return;
      this.failEvoScene(replaySceneryFailure(error));
    });
    return () => {
      if (this.evoScene === active) this.stopEvoScene();
    };
  }
  private onEvoSceneProgress(
    active: ActiveEvoScene,
    venue: Parameters<typeof streamVenue>[1],
    { state, roadVisible, resident, placements, triangles }: Parameters<NonNullable<Parameters<typeof streamVenue>[2]["onProgress"]>>[0],
  ) {
    if (this.evoScene !== active) return;
    if (state === "error") {
      this.failEvoScene("error");
      return;
    }
    this.canvas.dataset.evoSceneResidentCells = resident.join(" ");
    this.canvas.dataset.evoScenePlacements = String(placements);
    this.canvas.dataset.evoSceneTriangles = String(triangles);
    active.baseReady = resident.includes("base");
    if (active.baseReady && state === "ready" && !active.sceneryMeasured) {
      active.sceneryMeasured = true;
      this.measureVenueLoad("scenery-ready", active);
    }
    if (roadVisible !== active.roadVisible) {
      active.roadVisible = roadVisible;
      this.setLineOcclusion(roadVisible);
      this.setVenueLines(roadVisible ? venue.lines ?? null : null, roadVisible ? venue.routes ?? null : null);
    }
  }
  private measureVenueLoad(stage: "first-road-frame" | "scenery-ready", active: ActiveEvoScene) {
    const name = `RaceIQ scene: ${stage}`;
    performance.clearMeasures(name);
    const measure = performance.measure(name, {
      start: active.startedAt, end: performance.now(), detail: { game: this.pair.gameId, ...active.metrics },
    });
    this.surface.publishMeasure(measure);
    console.info(`[RaceIQ load] ${stage} ${measure.duration.toFixed(0)}ms`, measure.detail);
  }
  private setLineOcclusion(enabled: boolean) {
    for (const material of [
      this.edgePool.material, this.gatePool.material, this.centerLinePool.material, this.racingLinePoints.material,
      ...this.linePools.map(pool => pool.material), ...this.inputWalls.map(wall => wall.mesh.material), ...this.estimatedLines.map(line => line.material),
    ]) {
      material.depthTest = enabled;
      // Bias coplanar ribbons toward the camera without drawing through foreground geometry.
      material.polygonOffset = enabled;
      material.polygonOffsetFactor = -1;
      material.polygonOffsetUnits = -1;
      material.needsUpdate = true;
    }
  }
  private failEvoScene(state: ReplaySceneryFailure) {
    const active = this.evoScene;
    if (!active) return;
    this.stopEvoScene();
    active.onState(state);
  }
  private stopEvoScene() {
    const active = this.evoScene;
    if (!active) return;
    this.evoScene = null;
    active.abort.abort();
    active.stream?.dispose();
    this.evoSceneRoot.visible = false;
    this.setLineOcclusion(false);
    this.canvas.dataset.evoSceneVisible = "false";
    this.canvas.dataset.evoSceneOverview = "";
    this.canvas.dataset.evoSceneResidentCells = "";
    this.canvas.dataset.evoScenePlacements = "0";
    this.canvas.dataset.evoSceneTriangles = "0";
    if (!this.disposed) this.setVenueLines(null, null);
    if (!this.drawing) this.controllerChanged();
  }
  private outlineSource: readonly TrackPoint[] | null | undefined;
  private boundariesSource: TrackMapBoundaries | null | undefined;
  setOutline(outline: readonly TrackPoint[] | null, boundaries?: TrackMapBoundaries | null) {
    if (this.outlineSource === outline && this.boundariesSource === boundaries) return;
    this.outlineSource = outline;
    this.boundariesSource = boundaries;
    this.rebuildTrackGeometry();
  }
  private setVenueLines(lines: VenueLines | null, routes: readonly VenueRoute[] | null) {
    if (this.venueLines === lines && this.venueRoutes === routes) return;
    this.venueLines = lines;
    this.venueRoutes = routes;
    this.rebuildTrackGeometry();
  }
  /** A line across the road at each free-roam gate, at the height lap A drove through it; gates it never reached are skipped. */
  private buildGateRuns(): RibbonRun[] {
    const routes = this.venueRoutes;
    if (!routes) return [];
    const startColor = new THREE.Color(color("--track-start"));
    const checkpointColor = new THREE.Color(color("--status-warning"));
    const runs: RibbonRun[] = [];
    for (const { gates, path } of routes) {
      for (const gate of gates) {
        const run = this.buildGateRun(path, gate, gate.kind === "checkpoint" ? checkpointColor : startColor);
        if (run) runs.push(run);
      }
    }
    return runs;
  }
  private buildGateRun(path: VenueRoute["path"], gate: VenueRoute["gates"][number], tint: THREE.Color): RibbonRun | undefined {
    let nearest = -1, nearestSquared = Infinity;
    for (let i = 0; i < path.length; i++) {
      const squared = (path[i]!.x - gate.x) ** 2 + (path[i]!.z - gate.z) ** 2;
      if (squared < nearestSquared) { nearestSquared = squared; nearest = i; }
    }
    const before = path[Math.max(0, nearest - 1)], after = path[Math.min(path.length - 1, nearest + 1)];
    if (!before || !after) return undefined;
    const length = Math.hypot(after.x - before.x, after.z - before.z);
    if (!length) return undefined;
    // The gate spans the road square to the driving direction; its radius reaches the road's edge.
    const acrossX = -(after.z - before.z) / length * gate.radius, acrossZ = (after.x - before.x) / length * gate.radius;
    const y = this.gateElevation(gate);
    if (!Number.isFinite(y)) return undefined;
    const scaleX = this.evoSceneRoot.scale.x;
    return [-1, 1].map(side => ({
      x: (gate.x + side * acrossX) * scaleX - this.origin.x,
      y: y - this.origin.y,
      z: gate.z + side * acrossZ - this.origin.z,
      color: tint,
    }));
  }
  /** The elevation of lap A's nearest sample within reach of the gate, or NaN when it never came near. */
  private gateElevation(gate: VenueRoute["gates"][number]): number {
    const samples = this.pair.a.samples, elevations = this.lapElevations[0];
    const scaleX = this.evoSceneRoot.scale.x;
    let y = NaN, sampleSquared = (gate.radius + 10) ** 2;
    for (let i = 0; i < samples.length; i++) {
      const pose = spectateSamplePosition(samples[i]!);
      if (!pose) continue;
      const squared = (pose.x - gate.x * scaleX) ** 2 + (pose.z - gate.z) ** 2;
      if (squared < sampleSquared && Number.isFinite(elevations[i])) { sampleSquared = squared; y = elevations[i]!; }
    }
    return y;
  }
  private rebuildTrackGeometry() {
    const { outlineSource: outline, boundariesSource: boundaries } = this;
    const isEvo = this.pair.gameId === "ac-evo";
    const elevated = (lap: ReplayLap) => hasOwnHeight(this.pair.gameId, lap);
    const laps = this.pair.b ? [this.pair.a, this.pair.b] : [this.pair.a];
    // Any lap with recorded height lifts the track and cars onto it; iRacing records no world position.
    const useRecordedElevation = isEvo || laps.some(lap => elevated(lap) && lap.samples.some(sample => Number.isFinite(sample.values["motion.position-y"])));
    const elevationAt = useRecordedElevation ? recordedTrackElevation(laps.filter(elevated)) : undefined;
    const fallback = useRecordedElevation ? this.origin.y : 0;
    const lapElevation = (lap: ReplaySession["a"]) => this.pair.gameId === "iracing"
      ? lap.samples.map(sample => spectateSamplePosition(sample)?.y ?? this.origin.y)
      : replayElevations(lap.samples, elevated(lap), this.origin.y, elevationAt);
    this.lapElevations = [lapElevation(this.pair.a), this.pair.b ? lapElevation(this.pair.b) : []];
    const motionElevation = (lap: ReplaySession["a"], side: 0 | 1) => {
      if (!useRecordedElevation) return null;
      if (!lap.motionSamples) return this.lapElevations[side];
      // F1 motion samples are an ordered subset of the path's telemetry samples.
      let index = 0;
      return lap.motionSamples.map(sample => {
        while (lap.samples[index]!.time < sample.time) index++;
        return this.lapElevations[side][index]!;
      });
    };
    this.motionElevations = [motionElevation(this.pair.a, 0), this.pair.b ? motionElevation(this.pair.b, 1) : null];
    const native: TrackPoint[] = [];
    for (const sample of this.pair.a.samples) {
      const pose = spectateSamplePosition(sample);
      if (pose) native.push({ x: pose.x, z: pose.z });
    }
    const displayBoundaries = boundaries;
    // These endpoints already return game-world metres. Fitting their centerline
    // to a driven lap moves the track toward the car and changes its scale.
    const worldBoundaries = displayBoundaries?.coordSystem === "forza" || displayBoundaries?.coordSystem === "f1-2025" || displayBoundaries?.coordSystem === "acc" || displayBoundaries?.coordSystem === "ac-evo" || displayBoundaries?.coordSystem === "lmu-world" || displayBoundaries?.coordSystem === "ams2-world" || displayBoundaries?.coordSystem === "iracing-replay" || displayBoundaries?.coordSystem === "iracing-map";
    // Fitting a map to part of a lap can turn or mirror it, so maps in another frame wait for the whole lap.
    const lapComplete = isLapComplete(this.pair.a);
    let boundaryAlignment: TrackAlignment | null = worldBoundaries ? WORLD_ALIGNMENT : lapComplete && displayBoundaries && displayBoundaries.centerLine.length >= 5 ? computeAlignment(displayBoundaries.centerLine, native) : null;
    const validAlignment = (source: readonly TrackPoint[], alignment: TrackAlignment | null) => {
      if (!alignment || source.length < 5 || native.length < 5) return false;
      const bounds = pointBounds(native);
      if (!bounds) return false;
      const { minX, maxX, minZ, maxZ } = bounds;
      let error = 0,
        checks = 0;
      for (let i = 0; i < source.length; i += Math.max(1, Math.floor(source.length / 100))) {
        const p = applyAlignment(source[i]!, alignment);
        let nearest = Infinity;
        for (let j = 0; j < native.length; j += Math.max(1, Math.floor(native.length / 1000))) nearest = Math.min(nearest, Math.hypot(p.x - native[j]!.x, p.z - native[j]!.z));
        error += nearest;
        checks++;
      }
      return checks > 0 && error / checks <= Math.max(5, Math.max(maxX - minX, maxZ - minZ) * 0.025);
    };
    if (!worldBoundaries && !validAlignment(displayBoundaries?.centerLine ?? [], boundaryAlignment)) boundaryAlignment = null;
    // Fixed reference elevations only; never drape map geometry from selected-lap GPS.
    const referenceHeights = this.pair.gameId === "iracing" ? displayBoundaries?.vertexHeightsM : null;
    const aligned = (points: readonly (Point & { y?: number })[], alignment: TrackAlignment, heights?: readonly number[] | null): TrackPoint3[] =>
      liftTrackLine(points.map((point, index) => ({ ...applyAlignment(point, alignment), y: heights?.[index] ?? (useRecordedElevation ? point.y : undefined) })), elevationAt, fallback);
    const edgeColor = new THREE.Color(color("--app-text"));
    const drawEdge = (points: readonly TrackPoint3[], runs: RibbonRun[], dashed = true) => {
      const run: RibbonRun[number][] = [];
      let phase = 0, count = 0;
      const add = (a: TrackPoint3, b: TrackPoint3, t: number, alpha: number) => {
        const x = a.x + (b.x - a.x) * t - this.origin.x;
        const y = a.y + (b.y - a.y) * t - this.origin.y;
        const z = a.z + (b.z - a.z) * t - this.origin.z;
        const previous = run.at(-1);
        if (previous?.x === x && previous.y === y && previous.z === z && previous.alpha === alpha) return;
        run.push({ x, y, z, color: edgeColor, alpha });
      };
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!, b = points[i]!;
        const length = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        if (!Number.isFinite(length) || length === 0) continue;
        if (!dashed) {
          add(a, b, 0, 1);
          add(a, b, 1, 1);
          count++;
          continue;
        }
        for (let offset = 0; offset < length;) {
          const alpha = phase < 6 ? 1 : 0;
          const phaseRemaining = (alpha ? 6 : 7) - phase;
          const step = Math.min(length - offset, phaseRemaining);
          const end = offset + step;
          add(a, b, offset / length, alpha);
          add(a, b, end / length, alpha);
          phase = step === phaseRemaining ? (alpha ? 6 : 0) : phase + step;
          offset = end;
          count++;
        }
      }
      if (run.length > 1) runs.push(run);
      return count;
    };
    const racingDots = (points: readonly TrackPoint3[]) => {
      const positions: number[] = [];
      // Uniform metre spacing avoids clustering dots where source points are dense.
      let nextDot = 0;
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1]!, b = points[i]!;
        const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
        const length = Math.hypot(dx, dy, dz);
        if (!Number.isFinite(length) || length === 0) continue;
        while (nextDot < length) {
          const t = nextDot / length;
          positions.push(a.x + dx * t - this.origin.x, a.y + dy * t - this.origin.y, a.z + dz * t - this.origin.z);
          nextDot += 3;
        }
        nextDot -= length;
      }
      return positions;
    };
    const calibrated = (points?: readonly Point[] | null, heights?: readonly number[] | null) =>
      points && boundaryAlignment ? aligned(points, boundaryAlignment, heights) : [];
    const standardLeft = calibrated(displayBoundaries?.leftEdge, referenceHeights);
    const standardRight = calibrated(displayBoundaries?.rightEdge, referenceHeights);
    const firstEdge = displayBoundaries?.leftEdge[0];
    this.nativeEdgeHeights = useRecordedElevation && firstEdge !== undefined && "y" in firstEdge && Number.isFinite(firstEdge.y);
    const standardExtra = (displayBoundaries?.additionalSections ?? []).flatMap(section => [calibrated(section.leftEdge), calibrated(section.rightEdge)]);
    const standardRace = calibrated(displayBoundaries?.raceLine);
    const calibratedRuns: RibbonRun[] = [];
    let edgeCount = drawEdge(standardLeft, calibratedRuns) + drawEdge(standardRight, calibratedRuns);
    for (const edge of standardExtra) edgeCount += drawEdge(edge, calibratedRuns);
    let source = native.length > 1 ? "recorded-trace" : "unavailable";
    if (edgeCount) source = "calibrated-boundaries";
    else if (this.pair.gameId !== "iracing" && outline && outline.length > 1) {
      // ACC and LMU outlines are already oriented; fitting to a partial lap can mirror them.
      const worldOutline = this.pair.gameId === "acc" || this.pair.gameId === "lmu";
      const alignment = worldOutline ? WORLD_ALIGNMENT : lapComplete ? computeAlignment([...outline], native) : null;
      if (alignment && (worldOutline || validAlignment(outline, alignment))) {
        drawEdge(aligned(outline, alignment), calibratedRuns, false);
        source = "calibrated-outline";
      }
    }
    this.calibratedTrackGeometry = { edgeRuns: calibratedRuns, edgeCount, dots: racingDots(standardRace), raceLine: standardRace, centerRuns: [], source };
    this.venueTrackGeometry = null;
    const lines = this.venueLines;
    const venueLine = (points?: readonly TrackPoint3[]) => points && points.length > 1
      ? points.map(({ x, y, z }) => ({ x: x * this.evoSceneRoot.scale.x, y, z }))
      : null;
    const left = venueLine(lines?.leftEdge), right = venueLine(lines?.rightEdge), race = venueLine(lines?.raceLine), center = venueLine(lines?.centerLine);
    const extra = lines?.additionalSections?.flatMap(section => [venueLine(section.leftEdge), venueLine(section.rightEdge)]).filter(edge => edge !== null) ?? [];
    if (left || right || extra.length || race || center) {
      let edgeRuns = calibratedRuns;
      if (left || right || extra.length) {
        edgeRuns = [];
        edgeCount = drawEdge(left ?? standardLeft, edgeRuns) + drawEdge(right ?? standardRight, edgeRuns);
        for (const edge of extra.length ? extra : standardExtra) edgeCount += drawEdge(edge, edgeRuns);
      }
      const centerTint = new THREE.Color(color("--app-border"));
      this.venueTrackGeometry = {
        edgeRuns, edgeCount,
        dots: race ? racingDots(race) : this.calibratedTrackGeometry.dots,
        raceLine: race ?? standardRace,
        centerRuns: center ? [center.map(({ x, y, z }) => ({ x: x - this.origin.x, y: y - this.origin.y, z: z - this.origin.z, color: centerTint }))] : [],
        source: "native-venue",
      };
    }
    this.selectTrackGeometry(this.evoSceneRoot?.visible === true);
    this.focusLaneAvailable = false;
    this.focusCenterPoints = [[], []];
    this.focusNativePoints = [[], []];
    this.centerLineRuns = [];
    const standardCenter = calibrated(displayBoundaries?.centerLine, referenceHeights);
    const centerLine = standardCenter.length > 1 ? standardCenter : center ?? [];
    if (centerLine.length > 1) {
      const tint = new THREE.Color(color("--app-border"));
      this.centerLineRuns = [centerLine.map(point => ({ x: point.x - this.origin.x, y: (this.pair.gameId === "iracing" ? point.y : 0) - this.origin.y, z: point.z - this.origin.z, color: tint }))];
      const project = (lap: ReplaySession["a"], side: 0 | 1) => {
        const points = lap.samples.map((sample, i): FocusNativePoint => {
          const motion = lap.motionSamples ? sampleMotion(lap.motionSamples, sample.time, true, "opponentLapId" in lap.replay, lap.maximumGapSeconds) : null;
          const pose = motion ? motion.pose : spectateSamplePosition(sample);
          return {
            x: pose ? pose.x : NaN,
            y: this.lapElevations[side][i]!,
            z: pose?.z ?? NaN,
            distance: motion?.distance ?? sample.distance,
          };
        });
        this.focusNativePoints[side] = points;
        return projectFocusCenterline(points, centerLine);
      };
      this.focusCenterPoints = this.pair.b ? [project(this.pair.a, 0), project(this.pair.b, 1)] : [project(this.pair.a, 0), []];
      this.focusLaneAvailable = this.focusCenterPoints.some((points) => points.some(Boolean));
    }
    this.canvas.dataset.focusLaneAvailable = String(this.focusLaneAvailable);
    this.gateRuns = this.buildGateRuns();
    this.rebuildLines();
  }
  private selectTrackGeometry(nativeVisible: boolean) {
    const geometry = (nativeVisible && this.venueTrackGeometry) || this.calibratedTrackGeometry;
    if (geometry === this.visibleTrackGeometry) return;
    this.visibleTrackGeometry = geometry;
    const { edgeRuns, edgeCount, dots } = geometry;
    this.edgeRuns = edgeRuns;
    if (dots !== this.racingLinePositions) {
      this.racingLinePositions = dots;
      const previousDots = this.racingLinePoints;
      previousDots.removeFromParent();
      previousDots.dispose();
      this.racingLinePoints = new THREE.InstancedMesh(previousDots.geometry, previousDots.material, Math.max(1, dots.length / 3));
      this.racingLinePoints.count = dots.length / 3;
      this.racingLinePoints.frustumCulled = false;
      this.racingLinePoints.material.color.set(color("--track-racing-line"));
      this.overlayWindow.add(this.racingLinePoints);
      const spread = !this.pair.b && dots.length > 0 && this.onTrackRacingLine
        ? buildRaceLineSpread(this.pair.a, geometry.raceLine) : null;
      this.onTrackRacingLine?.(dots.length > 0, spread);
    }
    let edgeMin = Infinity, edgeMax = -Infinity, dotMin = Infinity, dotMax = -Infinity;
    for (const run of edgeRuns) for (const p of run) { edgeMin = Math.min(edgeMin, p.y); edgeMax = Math.max(edgeMax, p.y); }
    for (let i = 1; i < dots.length; i += 3) { dotMin = Math.min(dotMin, dots[i]!); dotMax = Math.max(dotMax, dots[i]!); }
    this.canvas.dataset.trackEdgeWorldYRange = edgeMin <= edgeMax ? `${edgeMin + this.origin.y},${edgeMax + this.origin.y}` : "";
    this.canvas.dataset.trackRacingLineWorldYRange = dotMin <= dotMax ? `${dotMin + this.origin.y},${dotMax + this.origin.y}` : "";
    this.canvas.dataset.trackRacingLineDots = String(dots.length / 3);
    this.canvas.dataset.trackEdgeCount = String(edgeCount);
    this.canvas.dataset.trackGeometrySource = geometry.source;
  }
  private isOpponentSide(side: 0 | 1): boolean {
    const lap = side === 0 ? this.pair.comparison.lapA : this.pair.comparison.lapB;
    return !!lap && "kind" in lap && lap.kind === "opponent";
  }
  private rebuildLines() {
    const channelMode = (!this.focus || this.focus.mode === "inputs") && this.inputWall;
    const palette = new Map<string, THREE.ColorRepresentation>();
    const tokenColor = (token: string) => {
      let resolved = palette.get(token);
      if (!resolved) { resolved = new THREE.Color(color(token)); palette.set(token, resolved); }
      return resolved;
    };
    // With input walls on, pedals get their own lines and the path itself stays a neutral centre line between them.
    const focusColor = (sample: SpectateSample) => tokenColor(channelMode ? "--app-text-muted" : this.focus ? this.focus.color(sample) : inputFocusColor(sample));
    const nativePoint = (sample: SpectateSample, y: number, pointColor = focusColor(sample), lift = 0, side = 0): FocusRenderPoint => {
      const pose = spectateSamplePosition(sample);
      const x = (pose ? pose.x : NaN) - this.origin.x, z = (pose?.z ?? NaN) - this.origin.z;
      return { x, y: y - this.origin.y, z, baseX: x, baseY: y - this.origin.y, baseZ: z, nx: 0, nz: 0, side, lift, color: pointColor };
    };
    const lanePoint = (point: FocusCenterPoint, sample: SpectateSample, native: FocusNativePoint, pointColor = focusColor(sample), lift = 0, side = 0): FocusLaneSource => ({
      x: point.x - this.origin.x, y: -this.origin.y, z: point.z - this.origin.z,
      baseX: point.x - this.origin.x, baseY: -this.origin.y, baseZ: point.z - this.origin.z, nx: point.tz, nz: -point.tx, side, lift,
      nativeX: native.x - this.origin.x, nativeY: native.y - this.origin.y, nativeZ: native.z - this.origin.z,
      tx: point.tx, tz: point.tz, time: sample.time, endTime: sample.time,
      distance: native.distance, endDistance: native.distance, color: pointColor,
    });
    const isNewLanePosition = (last: FocusLaneSource, center: FocusCenterPoint) =>
      (last.x - (center.x - this.origin.x)) ** 2 + (last.z - (center.z - this.origin.z)) ** 2 > 1e-16;
    /** Adds the step to `sample` to the lane; false when the car did not move along it. */
    const extendLane = (lane: FocusLaneSource[], priorCenter: FocusCenterPoint, prior: SpectateSample, priorNative: FocusNativePoint, center: FocusCenterPoint, sample: SpectateSample, native: FocusNativePoint): boolean => {
      if (!lane.length) lane.push(lanePoint(priorCenter, prior, priorNative));
      const last = lane[lane.length - 1];
      if (isNewLanePosition(last, center)) {
        lane.push(lanePoint(center, sample, native));
        return true;
      }
      last.color = focusColor(sample);
      holdLanePoint(last, center, sample, native);
      return false;
    };
    // Each pedal is its own line, spanning only where that pedal is pressed. Values are drawn sample-and-hold
    // (flat to the next reading, then a vertical step) so the recorded input is never interpolated or smoothed.
    // Readings coalesced into one instant were published before the next clock tick, so they share its span.
    const tracePedal = (channel: PedalChannel, index: 0 | 1, samples: readonly SpectateSample[], linked: readonly boolean[], recorded: FocusRenderPoint[][], projected: FocusLaneSource[][]) => {
      const elevations = this.lapElevations[index], centers = this.focusCenterPoints[index], natives = this.focusNativePoints[index];
      const channelColor = tokenColor(channel.token);
      let run: FocusRenderPoint[] = [], laneRun: FocusLaneSource[] = [];
      const flushRun = () => { if (run.length > 1) recorded.push(assignPathNormals(run)); run = []; };
      const flushLaneRun = () => { if (laneRun.length > 1) projected.push(laneRun); laneRun = []; };
      for (let i = 1; i < samples.length; i++) {
        const prior = samples[i - 1]!, sample = samples[i]!;
        const held = inputReadings(prior).map((values) => inputChannelFraction(values, channel.id));
        const next = inputChannelFraction(inputReadings(sample)[0]!, channel.id);
        if (!linked[i] || (next <= 0 && held.every((value) => value <= 0))) { flushRun(); flushLaneRun(); continue; }
        const from = nativePoint(prior, elevations[i - 1]!, channelColor, held[0], channel.side);
        const to = nativePoint(sample, elevations[i]!, channelColor, next, channel.side);
        if (!run.length) run.push(from);
        pushHeldSteps(run, from, to, held, next);
        const priorCenter = centers[i - 1], center = centers[i];
        if (!priorCenter || !center) { flushLaneRun(); continue; }
        if (!laneRun.length) laneRun.push(lanePoint(priorCenter, prior, natives[i - 1]!, channelColor, held[0], channel.side));
        extendPedalLane(laneRun, center, sample, natives[i]!, channel, channelColor, held, next);
      }
      flushRun(); flushLaneRun();
    };
    const extendPedalLane = (laneRun: FocusLaneSource[], center: FocusCenterPoint, sample: SpectateSample, native: FocusNativePoint, channel: PedalChannel, channelColor: THREE.ColorRepresentation, held: readonly number[], next: number) => {
      const last = laneRun[laneRun.length - 1]!;
      if (isNewLanePosition(last, center)) {
        pushHeldSteps(laneRun, last, lanePoint(center, sample, native, channelColor, next, channel.side), held, next);
        return;
      }
      last.lift = next;
      last.nx = center.tz; last.nz = -center.tx;
      holdLanePoint(last, center, sample, native);
    };
    /** The driven path as recorded and as projected onto the focus lane, split wherever two samples are not connected. */
    const tracePath = (index: 0 | 1, samples: readonly SpectateSample[], maximumGap: number | undefined) => {
      const elevations = this.lapElevations[index], centers = this.focusCenterPoints[index], natives = this.focusNativePoints[index];
      const recorded: FocusRenderPoint[][] = [], projected: FocusLaneSource[][] = [];
      let native: FocusRenderPoint[] = [], lane: FocusLaneSource[] = [];
      let prior: SpectateSample | null = null, priorCenter: FocusCenterPoint | null | undefined = null;
      let laneCount = 0;
      const pedalCounts = { brake: 0, throttle: 0, neutral: 0 };
      const linked: boolean[] = [];
      const extendNative = (from: SpectateSample, sample: SpectateSample, i: number) => {
        if (!native.length) native.push(nativePoint(from, elevations[i - 1]!));
        native.push(nativePoint(sample, elevations[i]!));
      };
      const flushNative = () => { if (native.length > 1) recorded.push(native); native = []; };
      const flushLane = () => { if (lane.length > 1) projected.push(lane); lane = []; };
      for (let i = 0; i < samples.length; i++) {
        const sample = samples[i]!, center: FocusCenterPoint | null | undefined = centers[i];
        const valid = spectateSamplePosition(sample) !== null;
        const from: SpectateSample | null = valid ? linkedPrior(prior, sample, maximumGap) : null;
        linked.push(from !== null);
        if (from) {
          extendNative(from, sample, i);
          pedalCounts[pressedPedal(sample.values)]++;
        } else flushNative();
        if (!from || !priorCenter || !center) flushLane();
        else if (extendLane(lane, priorCenter, from, natives[i - 1], center, sample, natives[i])) laneCount++;
        prior = valid ? sample : null;
        priorCenter = center;
      }
      flushNative(); flushLane();
      return { recorded, projected, linked, laneCount, pedalCounts };
    };
    const renderLap = (side: "a" | "b", index: 0 | 1, lap: SpectateLap) => {
      const { samples, maximumGapSeconds } = lap;
      const opponent = this.isOpponentSide(index);
      const estimated = estimatedRaceLineSegments(samples, opponent, maximumGapSeconds, this.lapElevations[index]);
      const { recorded, projected, linked, laneCount, pedalCounts } = tracePath(index, samples, opponent ? 0.3 : maximumGapSeconds);
      const channelRecorded: FocusRenderPoint[][] = [], channelProjected: FocusLaneSource[][] = [];
      if (channelMode) for (const channel of INPUT_CHANNELS) tracePedal(channel, index, samples, linked, channelRecorded, channelProjected);
      const nativeCount = pedalCounts.brake + pedalCounts.throttle + pedalCounts.neutral;
      this.canvas.dataset[`${side}RacingLineSegments`] = String(nativeCount);
      this.canvas.dataset[`${side}BrakeSegments`] = String(pedalCounts.brake);
      this.canvas.dataset[`${side}ThrottleSegments`] = String(pedalCounts.throttle);
      this.canvas.dataset[`${side}NeutralSegments`] = String(pedalCounts.neutral);
      this.canvas.dataset[`${side}FocusLaneSegments`] = String(laneCount);
      this.canvas.dataset[`${side}LineSegments`] = String(nativeCount);
      this.canvas.dataset[`${side}PedalLineRuns`] = String(channelRecorded.length);
      // The centre line renders first so the pedal lines paint over it.
      return { recorded, projected, channelRecorded: [...recorded, ...channelRecorded], channelProjected: [...projected, ...channelProjected], laneCount, estimated };
    };
    const a = renderLap("a", 0, this.pair.a), b = this.pair.b ? renderLap("b", 1, this.pair.b) : { recorded: [], projected: [], channelRecorded: [], channelProjected: [], laneCount: 0, estimated: [] };
    for (const [index, lap] of [a, b].entries()) {
      const line = this.estimatedLines[index]!;
      const positions = lap.estimated;
      translateEstimatedRaceLineToScene(positions, this.origin);
      line.geometry.dispose();
      line.geometry = new THREE.BufferGeometry();
      line.geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
      line.computeLineDistances();
      line.material.color.set(color(index === 0 ? "--comparison-lap-a" : "--comparison-lap-b"));
      this.estimatedLineCounts[index] = positions.length / 6;
      this.canvas.dataset[`${index === 0 ? "a" : "b"}EstimatedRacingLineSegments`] = String(this.estimatedLineCounts[index]);
    }
    this.canvas.dataset.estimatedRacingLineSegments = String(this.estimatedLineCounts[0] + this.estimatedLineCounts[1]);
    this.lineRuns = [a.recorded, b.recorded];
    this.channelMode = channelMode;
    this.canvas.dataset.inputWalls = String(channelMode);
    this.channelLineRuns = [a.channelRecorded, b.channelRecorded];
    this.channelLaneSources = [a.channelProjected, b.channelProjected];
    this.channelLaneRuns = [[], []];
    this.recordedLift = this.recordedSide = Number.NaN;
    this.projectedLaneSources = [a.projected, b.projected];
    this.laneHasProgress = [a.projected, b.projected].map((runs) => {
      let previous = -Infinity;
      return runs.every((run) => run.every((point) => {
        const valid = Number.isFinite(point.distance) && Number.isFinite(point.endDistance) && point.distance! >= previous && point.endDistance! >= point.distance!;
        previous = point.endDistance!;
        return valid;
      }));
    }) as [boolean, boolean];
    this.schematicLaneRuns = [[], []];
    this.focusLaneAvailable = this.centerLineRuns.length > 0 && a.laneCount + b.laneCount > 0;
    this.schematicLinesActive &&= this.focusLaneAvailable;
    this.canvas.dataset.focusLaneAvailable = String(this.focusLaneAvailable);
    this.wake();
  }
  /** Lays projected lane sources out beside their lap lane, lifting each point by its input amplitude. */
  private layoutFocusLanes(
    sources: readonly FocusLaneSource[][], outputs: (FocusRenderPoint & TimedFocusPoint)[][], laneOffsetPixels: number, opponent: boolean,
    blend: number, inputLift: number, channelPixels: number, channelWorld: number, viewX: number, viewY: number, viewZ: number, worldPerPixel: number,
  ) {
    for (let r = 0; r < sources.length; r++) {
      const source = sources[r]!, run = outputs[r] ??= source.map((point) => ({ ...point }));
      for (let p = 0; p < source.length; p++) {
        const point = source[p]!, output = run[p]!;
        const depth = (point.x - this.camera.position.x) * viewX + (point.y - this.camera.position.y) * viewY + (point.z - this.camera.position.z) * viewZ;
        offsetFocusLane(this.laneOffset, point, this.laneRight, this.laneUp, laneOffsetPixels + point.side * channelPixels, Math.max(this.camera.near, depth) * worldPerPixel);
        const sideWorld = point.side * channelWorld;
        output.x = THREE.MathUtils.lerp(point.nativeX + point.nx * sideWorld, point.x + this.laneOffset.x, blend);
        output.baseY = opponent ? -this.origin.y : THREE.MathUtils.lerp(point.nativeY, point.y + this.laneOffset.y, blend);
        output.y = output.baseY + point.lift * inputLift;
        output.z = THREE.MathUtils.lerp(point.nativeZ + point.nz * sideWorld, point.z + this.laneOffset.z, blend);
      }
    }
  }
  private initGeneration = 0;
  private rendererInit: Promise<unknown> | null = null;
  private rendererReset: Promise<void> | null = null;
  private disposal: Promise<void> | null = null;
  private async initialize() {
    const generation = ++this.initGeneration;
    try {
      await (this.rendererInit = this.renderer.init());
      if (this.disposed || generation !== this.initGeneration) return;
      await this.resources.loadCarModelConfigs();
      if (this.disposed || generation !== this.initGeneration) return;
      const loads = [this.loadCar(0)];
      if (this.pair.b) loads.push(this.loadCar(1));
      const results = await Promise.allSettled(loads);
      if (this.disposed || generation !== this.initGeneration) return;
      const failures = results.map((result, index) => {
        if (result.status === "rejected") {
          console.error("Spectate car model initialization failed", result.reason);
          this.groups[index]!.visible = false;
        }
        return result.status === "rejected";
      });
      const initial = this.controller.getSnapshot();
      this.groups[0].visible = !failures[0] && !!initial.a?.pose;
      this.groups[1].visible = !failures[1] && !!initial.b?.pose;
      this.canvas.dataset.sideAState = initial.a?.pose ? "ready" : "pose-unavailable";
      if (this.pair.b) this.canvas.dataset.sideBState = initial.b?.pose ? "ready" : "pose-unavailable";
      if (failures[0]) this.canvas.dataset.sideAState = "model-unavailable";
      if (failures[1]) this.canvas.dataset.sideBState = "model-unavailable";
      if (failures.every(Boolean)) {
        this.rejectPendingFrames(new Error("Scene initialization failed"));
        this.error("scene.model-unavailable");
        return;
      }
      this.initialized = true;
      this.canvas.dataset.rendererBackend = (this.renderer.backend as typeof this.renderer.backend & { isWebGPUBackend?: boolean }).isWebGPUBackend ? "webgpu" : "webgl2";
      this.fit();
      this.startNextFrameRequest();
      this.wake();
    } catch (error) {
      if (this.disposed || generation !== this.initGeneration) return;
      console.error("Spectate renderer initialization failed", error);
      this.rejectPendingFrames(new Error("Scene initialization failed"));
      this.initialized = false;
      this.error("scene.renderer-init");
    }
  }
  private async loadCar(i: 0 | 1): Promise<void> {
    const slot = this.slots[i],
      gen = ++slot.generation;
    if (slot.body) {
      this.groups[i].remove(slot.body.root);
      slot.body.dispose();
      slot.body = null;
    }
    slot.drivetrain?.dispose();
    slot.drivetrain = null;
    if (slot.wheelInfo) for (const label of slot.wheelInfo.labels) if (label) disposeWheelLabelResource(label);
    slot.wheelInfo = null;
    for (const wheel of slot.wheels) disposeWheelResource(wheel);
    slot.wheels = [];
    for (const spring of slot.springs) disposeSuspensionSpringResource(spring);
    slot.springs = [];
    slot.config = null;
    if (this.trails[i]) disposeTireTrailResource(this.trails[i]);
    this.trails[i] = null;
    const fullTrail = this.fullTrails[i];
    if (fullTrail) disposeTireTrailResource(fullTrail.trail);
    this.fullTrails[i] = null;
    const lap = i ? this.pair.b && this.pair.comparison.lapB : this.pair.comparison.lapA;
    if (!lap) return;
    const selection = this.resources.resolveCarModelSelection(this.pair.gameId, lap.carId);
    if (!selection.model.hasModel) throw new Error("scene.model-unavailable");
    let model = selection.model;
    let generic = selection.label === "generic";
    let installedBody = false;
    const mode = this.carModelMode === "hidden" ? "solid" : this.carModelMode;
    let body: CarBodyInstance | undefined;
    if ((this.pair.gameId === "ac-evo" || this.pair.gameId === "fm-2023") && lap.carId) {
      const installed = await loadInstalledCarBody(
        model, `${sceneApis[this.pair.gameId]}/car.glb?carId=${encodeURIComponent(lap.carId)}`, mode,
      );
      if (installed) {
        body = installed.body;
        model = installed.model;
        generic = false;
        installedBody = true;
      }
      if (this.disposed || gen !== slot.generation) {
        body?.dispose();
        return;
      }
    } else if (this.pair.gameId === "f1-2025" && !this.installedF1CarUnavailable) {
      const installed = { ...model, ...f1InstalledCarAxles, modelPath: f1InstalledCarPath };
      try {
        body = await createCarBody(installed, mode, 0, true, { prealignedBody: true });
        model = installed;
        installedBody = true;
        // The 2025 McLaren has team ordinal 8; other recordings use a representative body.
        generic = lap.carId !== "8";
      } catch {
        this.installedF1CarUnavailable = true;
      }
      if (this.disposed || gen !== slot.generation) {
        body?.dispose();
        return;
      }
    }
    body ??= await createCarBody(model, mode, model.glbOffsetX ?? 0, true);
    if (this.disposed || gen !== slot.generation) {
      body.dispose();
      return;
    }
    if (this.carModelMode !== "hidden" && mode !== this.carModelMode) {
      body.dispose();
      return this.loadCar(i);
    }
    if (this.pair.b) body.setTint(() => new THREE.Color(color(i ? "--comparison-lap-b" : "--comparison-lap-a")));
    else body.refreshTheme();
    this.genericModels[i] = generic;
    slot.body = body;
    slot.groundLift = installedBody ? 0 : ((model.frontTireRadius ?? model.tireRadius) + (model.rearTireRadius ?? model.tireRadius)) / 2;
    this.modelBoundsScratch.setFromObject(body.root).getSize(this.sizeScratch);
    const modelLength = Math.max(this.sizeScratch.x, this.sizeScratch.z);
    if (Number.isFinite(modelLength) && modelLength > 0) this.modelLengths[i] = modelLength;
    const adapter = getGame(this.pair.gameId);
    const temperature = resolveAnalysisTelemetry(adapter).tireTemperature;
    slot.config = {
      carModel: model,
      gameId: this.pair.gameId,
      temperatureSemanticId: temperature.source !== "unavailable" && temperature.binding?.kind === "value"
        ? temperature.binding.semanticId : "tire.temperature.surface.representative",
      temperatureThresholds: adapter.tireTempThresholds,
      // Forza worlds are mirror images of the real circuits.
      mirroredWorld: this.pair.gameId === "fm-2023",
    };
    // World position and heading already account for F1's reflected X axis.
    // Mirroring the car here would place its left wheels on the driver's right.
    slot.wheels = createAnalysisWheels(this.groups[i], model);
    slot.springs = Array.from({ length: 4 }, () => createSuspensionSpringResource(this.scene));
    for (const spring of slot.springs) spring.spring.group.visible = spring.rod.group.visible = false;
    slot.drivetrain = createDrivetrainResource();
    slot.drivetrain.update(model);
    this.groups[i].add(slot.drivetrain.root);
    this.canvas.dataset[i === 0 ? "aWheelCount" : "bWheelCount"] = String(slot.wheels.length);
    this.canvas.dataset[i === 0 ? "aModelPath" : "bModelPath"] = model.modelPath;
    this.groups[i].add(body.root);
  }
  private updateWheelAnimations(snapshot: SpectateSnapshot, heaveA: readonly number[] | null, heaveB: readonly number[] | null, now: number, nativeViewVisible: boolean) {
    const playing = snapshot.playing && !snapshot.seeking;
    const elapsed = playing && this.lastWheelUpdate !== null ? (now - this.lastWheelUpdate) / 1000 : 0;
    if (!playing || !nativeViewVisible) this.lastWheelUpdate = null;
    if (nativeViewVisible) {
      this.updateWheels(0, snapshot.a, heaveA, elapsed, snapshot.speed, playing, now, snapshot.seekGeneration);
      this.updateWheels(1, snapshot.b, heaveB, elapsed, snapshot.speed, playing, now, snapshot.seekGeneration);
      this.lastWheelUpdate = playing ? now : null;
    }
  }
  private updateWheels(side: 0 | 1, reading: SpectateReading | null, heave: readonly number[] | null, elapsed: number, speed: number, playing: boolean, now: number, seekGeneration: number) {
    const slot = this.slots[side];
    if (!reading || !slot.config) return;
    const frame: SemanticAnalysisFrame = { values: reading.values, states: {}, freshness: {} };
    if (slot.body) this.updateBody(side, slot.body, slot.config.carModel, reading, heave ?? NO_HEAVE);
    const readings = updateAnalysisWheels(slot.wheels, frame, slot.config, elapsed, speed, playing);
    if (this.tireInfo && this.tireInfoOptions) this.updateWheelLabels(side, slot, slot.config, reading, readings, this.tireInfoOptions, playing, now, seekGeneration);
    else if (slot.wheelInfo) hideWheelLabels(slot.wheelInfo);
  }
  private updateWheelLabels(side: 0 | 1, slot: Slot, config: AnalysisWheelConfig, reading: SpectateReading, readings: ReturnType<typeof updateAnalysisWheels>, options: TireInfoOptions, playing: boolean, now: number, seekGeneration: number) {
    const info = slot.wheelInfo ??= {
      labels: [], previousWear: [null, null, null, null], wearRates: [0, 0, 0, 0],
      timestamp: null, readingTime: null, lastUpdate: -Infinity, labelGeneration: -1, playing: null,
      configurationGeneration: this.tireInfoGeneration, invalidationGeneration: 0, seekGeneration,
    };
    this.trackWheelHistory(info, reading.time, seekGeneration, playing);
    updateWearRates(info, reading, slot.wheels.length);
    const labelGeneration = this.tireInfoGeneration + info.invalidationGeneration;
    const refresh = wheelLabelsNeedRefresh(playing, now, info.lastUpdate, labelGeneration, info.labelGeneration);
    for (let index = 0; index < slot.wheels.length; index++) {
      if (refresh) {
        const labelConfig = wheelLabelConfig(reading.values, index, readings[index]!, info.wearRates[index]!, options, options.pressureOptimal[side], config.temperatureThresholds);
        this.refreshWheelLabel(info, slot.wheels[index]!, index, labelConfig, now, labelGeneration, playing);
      }
      const label = info.labels[index];
      if (label) { label.sprite.visible = true; updateWheelLabelScale(label, this.camera); }
    }
    if (refresh) { info.lastUpdate = now; info.labelGeneration = labelGeneration; info.playing = playing; }
  }
  /** Moves the body on its springs and stretches the spring between each wheel and the body. */
  private updateBody(side: 0 | 1, body: CarBodyInstance, model: CarModelEnrichment, reading: SpectateReading, heave: readonly number[]) {
    const lap = side === 0 ? this.pair.a : this.pair.b;
    const profile = this.suspensions[side]?.profile ?? null;
    const suspension = replaySpringTravel(reading.values, lap, this.pair.gameId, profile);
    // Body bounce: recorded travel in metres around the lap median, so the car rests at its usual
    // height. Body pitch and roll come from the road/chassis attitude split in pose().
    body.root.position.y = -meanHeave(heave);
    const group = this.groups[side], { springs } = this.slots[side];
    group.updateMatrixWorld(true);
    for (const spring of springs) spring.spring.group.visible = spring.rod.group.visible = suspension !== null && group.visible;
    if (!suspension) return;
    const thresholds = replaySpringThresholds(lap, this.pair.gameId, profile);
    for (let index = 0; index < springs.length; index++) this.stretchSpring(springs[index]!, index, model, group, heave[index]!, suspension[index]!, thresholds[index]!);
  }
  private stretchSpring(spring: SuspensionSpringResource, index: number, model: CarModelEnrichment, group: THREE.Group, heave: number, travel: number, thresholds: Parameters<typeof updateSuspensionSpringResource>[5]) {
    const center = model.wheelCenters?.[index];
    const x = center?.[0] ?? axleOffset(model, index);
    const y = center?.[1] ?? 0;
    const sign = index % 2 === 0 ? -1 : 1;
    const z = (center?.[2] ?? sign * halfTrack(model, index)) - sign * 0.35;
    const bodyEnd = group.localToWorld(this.springBodyScratch.set(x, y + 0.23 - heave, z));
    const wheelEnd = group.localToWorld(this.springWheelScratch.set(x, y, z));
    updateSuspensionSpringResource(spring, this.camera,
      [bodyEnd.x, bodyEnd.y, bodyEnd.z],
      [wheelEnd.x, wheelEnd.y, wheelEnd.z],
      travel, thresholds, Math.max(1, this.canvas.clientHeight));
  }
  /** Forgets wear history after a seek or gap, and invalidates labels painted for another state. */
  private trackWheelHistory(info: WheelInfoState, readingTime: number, seekGeneration: number, playing: boolean) {
    const discontinuity = wheelHistoryDiscontinuity(info.readingTime, readingTime, info.seekGeneration, seekGeneration);
    if (discontinuity) {
      info.timestamp = null;
      info.previousWear.fill(null);
      info.wearRates.fill(0);
    }
    const stateChanged = info.playing !== null && playing !== info.playing;
    if (discontinuity || stateChanged || info.configurationGeneration !== this.tireInfoGeneration) {
      info.invalidationGeneration++;
      info.configurationGeneration = this.tireInfoGeneration;
    }
    info.seekGeneration = seekGeneration;
    info.readingTime = readingTime;
  }
  private refreshWheelLabel(info: WheelInfoState, wheel: WheelResource, index: number, config: WheelLabelConfig, now: number, generation: number, playing: boolean) {
    const existing = info.labels[index];
    if (existing) {
      updateWheelLabelResource(existing, config, now, generation, playing);
      return;
    }
    const label = createWheelLabelResource(this.scene, config);
    label.baseScale *= 0.6;
    wheel.root.add(label.sprite);
    info.labels[index] = label;
  }
  private updateFullTrail(side: 0 | 1) {
    const lap = side ? this.pair.b : this.pair.a;
    const config = this.slots[side].config;
    let cached = this.fullTrails[side];
    if (this.tireTrailMode !== "full" || !lap || !config) {
      if (cached) cached.trail.mesh.visible = false;
      return 0;
    }
    const samples = lap.motionSamples ?? lap.samples;
    const elevations = this.motionElevations[side];
    const contactDrop = this.contactDrop(side);
    if (!cached || cached.samples !== samples || cached.elevations !== elevations || cached.contactDrop !== contactDrop) {
      if (cached) disposeTireTrailResource(cached.trail);
      const trail = createFullTireTrail(this.scene, config.carModel, samples, {
        gameId: this.pair.gameId, origin: this.origin, elevations,
        maximumGap: "opponentLapId" in lap.replay ? 0.3 : lap.maximumGapSeconds ?? 0.1,
        contactDrop,
      });
      this.fullTrails[side] = cached = { samples, elevations, contactDrop, trail };
    }
    const { mesh } = cached.trail;
    mesh.visible = mesh.count > 0;
    mesh.scale.y = this.schematicLinesActive ? 0 : 1;
    mesh.position.y = this.schematicLinesActive ? -this.origin.y : 0;
    return mesh.count;
  }
  private updateTrail(side: 0 | 1, reading: SpectateReading | null, worldY = reading?.pose?.y) {
    let trail = this.trails[side];
    const config = this.slots[side].config;
    if (this.tireTrailMode !== "short" || !reading?.pose || !config) {
      if (trail) trail.mesh.visible = false;
      return;
    }
    const lap = side ? this.pair.b : this.pair.a;
    if (!lap) return;
    const samples = lap.motionSamples ?? lap.samples;
    if (!trail) {
      this.trails[side] = trail = createTireTrailResource(this.scene, config.carModel);
      // Convert the wheel mounts only. Recorded lateral travel uses the existing trail transform.
      if (getGame(this.pair.gameId).replayTrailMountSign === -1) {
        for (const offset of trail.offsets) offset[1] = -offset[1];
      }
    }
    let low = 0, high = samples.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (samples[mid].time <= reading.time) low = mid + 1;
      else high = mid;
    }
    const end = low - 1;
    const next = samples[low];
    if (end < 0 || (samples[end].time < reading.time && next && next.run !== samples[end].run)) {
      trail.mesh.visible = false;
      return;
    }
    const frames = this.trailFrames[side];
    let count = 0;
    // Keep only contiguous, recorded positions. Never bridge missing data or runs.
    for (let index = end; index >= Math.max(0, end - 64); index--) {
      const sample = samples[index];
      if (sample.run !== samples[end].run ||
          !Number.isFinite(sample.values["motion.position-x"]) ||
          !Number.isFinite(sample.values["motion.position-z"]) ||
          !Number.isFinite(sample.values["motion.yaw"])) break;
      count++;
    }
    for (let index = 0; index < count; index++) {
      const values = samples[end - count + 1 + index].values;
      if (frames[index]) frames[index].values = values;
      else frames[index] = { values, states: {}, freshness: {} };
    }
    frames.length = count;
    // End the ribbon at the same interpolated pose as the rendered wheels.
    // Keep recorded history fixed in world space instead of moving it with the car.
    const head = this.trailHeads[side];
    head.values["motion.position-x"] = reading.pose.x;
    head.values["motion.position-y"] = worldY;
    head.values["motion.position-z"] = reading.pose.z;
    head.values["motion.yaw"] = reading.pose.yaw;
    const evo = this.pair.gameId === "ac-evo";
    if (evo) {
      head.values["motion.pitch"] = reading.pose.pitch;
      head.values["motion.roll"] = reading.pose.roll;
    }
    if (samples[end].time < reading.time) frames.push(head);
    else if (count && worldY !== reading.pose.y) frames[count - 1]!.values = head.values;
    updateTireTrailResource(trail, frames, frames.length - 1, this.pair.gameId, evo ? config.carModel : undefined, this.contactDrop(side));
    frames.length = count;
    trail.mesh.visible = trail.mesh.count > 0;
    if (trail.mesh.visible) {
      trail.mesh.position.set(reading.pose.x - this.origin.x, worldY! - this.origin.y, reading.pose.z - this.origin.z);
      trail.mesh.rotation.y = evo ? 0 : reading.pose.yaw - Math.PI / 2;
      trail.mesh.scale.z = evo ? 1 : -1;
    }
  }
  retry = () => {
    if (this.disposed || this.rendererReset) return;
    this.canvas.dataset.sceneRendered = "false";
    this.error("");
    this.ready(false);
    this.initialized = false;
    this.frameError = null;
    this.initGeneration++;
    this.cancelFrame();
    this.releaseCaptureTarget();
    this.slots.forEach((slot, index) => {
      slot.generation++;
      if (slot.body) {
        this.groups[index].remove(slot.body.root);
        slot.body.dispose();
        slot.body = null;
      }
    });
    this.rendererReset = this.resetRenderer().finally(() => { this.rendererReset = null; });
  };
  private async resetRenderer() {
    try {
      await this.disposeRenderer();
      if (this.disposed) return;
      this.renderer = this.createRenderer();
      this.resizePending = this.pendingWidth > 0;
      void this.initialize();
    } catch (error) {
      if (this.disposed) return;
      this.rejectPendingFrames(new Error("Scene initialization failed", { cause: error }));
      this.error("scene.renderer-init");
    }
  }
  private fit() {
    const box = new THREE.Box3();
    const point = this.positionScratch;
    for (const samples of [this.pair.a.samples, ...(this.pair.b ? [this.pair.b.samples] : [])])
      for (const sample of samples) {
        const pose = spectateSamplePosition(sample);
        if (pose) box.expandByPoint(point.set(pose.x - this.origin.x, -this.origin.y, pose.z - this.origin.z));
      }
    if (!isLapComplete(this.pair.a)) {
      for (const run of this.edgeRuns) for (const edge of run) box.expandByPoint(point.set(edge.x, -this.origin.y, edge.z));
    }
    if (box.isEmpty()) return;
    box.getCenter(this.centerScratch);
    box.getSize(this.sizeScratch);
    const aspect = Math.max(this.camera.aspect, 0.25);
    const halfWidth = Math.max(this.sizeScratch.x, 20) * 0.55;
    const halfDepth = Math.max(this.sizeScratch.z, 20) * 0.55;
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    this.fitRadius = Math.max(20, (Math.max(halfDepth, halfWidth / aspect) / Math.tan(fov / 2)) * 1.12);
    this.controls.target.copy(this.centerScratch);
    if (this.directionLock) {
      const pose = this.controller.getSnapshot().a?.pose ?? this.controller.getSnapshot().b?.pose;
      const sceneYaw = pose ? pose.yaw : 0;
      this.sphericalScratch.set(this.fitRadius, CHASE_CAMERA_PHI, pose ? sceneYaw + Math.PI : 0);
      this.lockHeading = pose ? sceneYaw : null;
      this.camera.position.setFromSpherical(this.sphericalScratch).add(this.centerScratch);
    } else {
      this.sphericalScratch.set(this.fitRadius, 0.002, 0);
      this.camera.position.setFromSpherical(this.sphericalScratch).add(this.centerScratch);
    }
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.controls.target);
    this.controls.update();
  }
  private poseElevation(reading: SpectateReading | null, side: 0 | 1): number | undefined {
    if (!reading?.pose) return undefined;
    const pose = reading.pose;
    const elevations = this.motionElevations[side];
    const lap = side === 0 ? this.pair.a : this.pair.b;
    if (!elevations || !lap) return pose.y;
    // Opponent height comes from the recorded track, not its own telemetry (AC EVO excepted).
    const ownHeight = hasOwnHeight(this.pair.gameId, lap);
    if (!lap.motionSamples || reading.exactFrame) {
      const y = ownHeight ? reading.values["motion.position-y"] : undefined;
      if (typeof y === "number" && Number.isFinite(y)) return y;
      if (reading.exactFrame) return replayElevationAtTime(lap.samples, this.lapElevations[side], reading.time) ?? pose.y;
    }
    return replayElevationAtTime(lap.motionSamples ?? lap.samples, elevations, reading.time) ?? pose.y;
  }
  /** Brings each side's cached heave profile and chassis fit up to date with its lap's samples. */
  private refreshSuspensions() {
    const { a, b } = this.pair;
    this.suspensions[0] = a ? resolveLapSuspension(this.suspensions[0], a.samples, this.pair.gameId) : null;
    this.suspensions[1] = b ? resolveLapSuspension(this.suspensions[1], b.samples, this.pair.gameId) : null;
  }
  /** One reading's suspension heave in metres, in the side's own scratch; null without valid four-wheel travel. */
  private sideHeave(reading: SpectateReading | null, side: 0 | 1): readonly number[] | null {
    const suspension = this.suspensions[side];
    if (!reading || !suspension) return null;
    const heave = this.heaveScratch[side];
    return suspensionHeave(reading.values["suspension.suspension-travel-m"], suspension.profile, heave) ? heave : null;
  }
  /**
   * Recorded position is the chassis, which already sinks as the suspension compresses. Lift the
   * car group (wheels) by that compression so the wheels hold the road; the body's bounce offset
   * in updateWheels cancels it, leaving the body at its recorded height. Opponent laps (AC EVO
   * included) have no recorded height of their own to undo, so they skip the lift.
   */
  private carGroupElevation(reading: SpectateReading | null, side: 0 | 1, poseY: number | undefined, heave: readonly number[] | null): number | undefined {
    const lap = side === 0 ? this.pair.a : this.pair.b;
    const recordedY = reading?.values["motion.position-y"];
    if (poseY === undefined || !lap || !heave || isOpponentLap(lap) || typeof recordedY !== "number" || !Number.isFinite(recordedY)) return poseY;
    return poseY + meanHeave(heave);
  }
  /**
   * Recorded pitch and roll are the chassis in the world: road grade and banking plus the body moving
   * on its springs. Wheels follow the drawn road and only the body rides the springs, so the split is
   * chassis = suspension-fitted attitude (body) and road = recorded minus chassis (car group).
   * The car group takes only the road the scene draws: grade where the track is lifted to recorded
   * height, banking on installed scenery or on edges with the game's own heights. Schematic edges
   * lifted from the recorded path share its height across the track, so they carry no banking,
   * and a car rolled by it would hang off one side.
   */
  private carAttitude(reading: SpectateReading | null, side: 0 | 1, heave: readonly number[] | null): CarAttitude {
    const attitude = this.attitudeScratch[side]!;
    attitude.chassis.pitch = attitude.chassis.roll = 0;
    const fit = this.suspensions[side]?.fit;
    if (fit && heave) chassisAttitude(heave, fit, attitude.chassis);
    const signs = SCENE_ATTITUDE_SIGNS[this.pair.gameId];
    const elevated = this.motionElevations[side] !== null;
    const banked = elevated && (this.evoScene?.roadVisible === true || this.nativeEdgeHeights);
    attitude.roadPitch = elevated ? (reading?.pose?.pitch ?? 0) * signs.pitch - attitude.chassis.pitch : 0;
    attitude.roadRoll = banked ? (reading?.pose?.roll ?? 0) * signs.roll - attitude.chassis.roll : 0;
    return attitude;
  }
  /**
   * AC EVO and LMU record the chassis, not the road: route edges with their own heights and installed scenery sit
   * about CONTACT_DROP_M below it, so a catalogue car drops onto them instead of resting on recorded height.
   */
  private carLift(side: 0 | 1): number {
    const lift = this.slots[side].groundLift;
    return lift && this.nativeRoad() ? lift - CONTACT_DROP_M : lift;
  }
  private nativeRoad(): boolean {
    return (this.pair.gameId === "ac-evo" || this.pair.gameId === "lmu") && (this.nativeEdgeHeights || this.evoScene?.roadVisible === true);
  }
  /** Road depth below the recorded position: none for lifted catalogue cars, which touch the road at recorded height unless it has its own. */
  private contactDrop(side: 0 | 1): number {
    return this.slots[side].groundLift && !this.nativeRoad() ? 0 : CONTACT_DROP_M;
  }
  private pose(group: THREE.Group, pose: SpectatePose | null, side: 0 | 1, worldY: number | undefined, attitude: CarAttitude) {
    const name = side === 0 ? "a" : "b";
    // CarBody's canonical front is +X; Analyse's semantic yaw points [sin(yaw), cos(yaw)].
    if (pose) {
      group.position.set(pose.x - this.origin.x, (worldY ?? pose.y) + this.carLift(side) - this.origin.y, pose.z - this.origin.z);
      const yaw = pose.yaw - Math.PI / 2;
      group.rotation.set(attitude.roadRoll, yaw, attitude.roadPitch, "YZX");
      const bodyRoot = this.slots[side].body?.root;
      // Keep the model's canonical yaw alignment; only roll and pitch follow the recorded chassis.
      if (bodyRoot) bodyRoot.rotation.set(attitude.chassis.roll, bodyRoot.rotation.y, attitude.chassis.pitch);
    }
    this.canvas.dataset[`${name}RenderedCarWorldY`] = pose ? String(group.position.y + this.origin.y) : "";
    this.canvas.dataset[`${name}RenderedCarPitch`] = pose ? String(group.rotation.z) : "";
    this.canvas.dataset[`${name}RenderedCarRoll`] = pose ? String(group.rotation.x) : "";
  }
  requestFrame(index: number): Promise<void> {
    if (this.disposed) return Promise.reject(new Error("Scene runtime disposed"));
    if (this.frameError) return Promise.reject(this.frameError);
    if (!Number.isInteger(index) || index < 0 || !lapFrame(this.pair.a, index)) return Promise.reject(new Error("Replay frame unavailable"));
    if (!this.pendingFrames.length && this.controller.getSnapshot().playing) {
      this.resumePlaybackAfterFrames = true;
      this.controller.pause();
    }
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    this.pendingFrames.push({ index, seeking: false, targetTime: null, resolve, reject });
    this.startNextFrameRequest();
    this.wake();
    return promise;
  }
  private startNextFrameRequest() {
    const pending = this.pendingFrames[0];
    if (!this.initialized || !pending || pending.seeking || this.disposed) return;
    pending.seeking = true;
    const fail = (cause?: unknown) => {
      if (this.disposed || this.pendingFrames[0] !== pending) return;
      this.pendingFrames.shift()!.reject(new Error("Replay frame unavailable", { cause }));
      this.startNextFrameRequest();
      this.restorePlaybackAfterFrameRequests();
    };
    const finish = () => {
      if (this.disposed || this.pendingFrames[0] !== pending) return;
      const snapshot = this.controller.getSnapshot();
      pending.targetTime = snapshot.a?.time ?? null;
      pending.seekGeneration = snapshot.seekGeneration;
      if (pending.targetTime === null) fail();
      else this.wake();
    };
    try {
      const seeking = this.controller.seekFrame("a", pending.index);
      if (seeking) void seeking.then(finish).catch(fail);
      else finish();
    } catch (error) {
      fail(error);
    }
  }
  private matchesFrameRequest(snapshot: Pick<SpectateSnapshot, "a" | "seekGeneration">) {
    const pending = this.pendingFrames[0];
    return !!pending && pending.targetTime !== null && snapshot.a?.time === pending.targetTime && snapshot.seekGeneration === pending.seekGeneration;
  }
  private settleRenderedFrame(snapshot: Pick<SpectateSnapshot, "a" | "seekGeneration">) {
    if (this.matchesFrameRequest(snapshot)) {
      this.pendingFrames.shift()!.resolve();
      this.startNextFrameRequest();
    } else {
      const pending = this.pendingFrames[0];
      if (pending?.seekGeneration !== undefined && snapshot.seekGeneration > pending.seekGeneration) {
        this.pendingFrames.shift()!.reject(new Error("Replay frame superseded by another seek"));
        this.startNextFrameRequest();
      }
    }
    this.restorePlaybackAfterFrameRequests();
  }
  private restorePlaybackAfterFrameRequests() {
    if (!this.pendingFrames.length && this.resumePlaybackAfterFrames) {
      this.resumePlaybackAfterFrames = false;
      if (!this.disposed) this.controller.play();
    }
  }
  private renderCaptureTarget(): THREE.RenderTarget {
    const { width, height } = this.surface.canvas;
    if (!width || !height) throw new Error("Scene canvas has no dimensions");
    if (!this.captureTarget || this.captureTarget.width !== width || this.captureTarget.height !== height) {
      this.releaseCaptureTarget();
      this.captureTarget = new THREE.RenderTarget(width, height, { format: THREE.RGBAFormat, type: THREE.UnsignedByteType });
    }
    const target = this.captureTarget;
    this.renderer.setRenderTarget(target);
    try {
      this.renderScene();
    } finally {
      this.renderer.setRenderTarget(null);
    }
    return target;
  }
  /**
   * Draws the venue and track lines first, so terrain and scenery hide lines behind them,
   * then cars and markers over a cleared depth buffer, so scenery never hides a car.
   */
  private renderScene(): void {
    const { renderer, scene, camera, evoSceneRoot, overlayWindow } = this;
    if (!evoSceneRoot.visible) {
      renderer.render(scene, camera);
      return;
    }
    const hidden = this.venuePassHidden;
    hidden.length = 0;
    for (const child of scene.children) {
      if (child === evoSceneRoot || child === overlayWindow || child instanceof THREE.Light || !child.visible) continue;
      child.visible = false;
      hidden.push(child);
    }
    scene.backgroundNode = this.evoScene?.style === "textured" ? this.sky : null;
    try {
      renderer.render(scene, camera);
    } finally {
      scene.backgroundNode = null;
      for (const child of hidden) child.visible = true;
    }
    evoSceneRoot.visible = false;
    const overlaysVisible = overlayWindow.visible;
    overlayWindow.visible = false;
    renderer.autoClear = false;
    try {
      renderer.clearDepth();
      renderer.render(scene, camera);
    } finally {
      renderer.autoClear = true;
      evoSceneRoot.visible = true;
      overlayWindow.visible = overlaysVisible;
    }
  }
  async captureBitmap(): Promise<ImageBitmap> {
    if (this.disposed || !this.initialized) throw new Error("Scene runtime unavailable");
    const target = this.captureFramePinned ? this.captureTarget! : this.renderCaptureTarget();
    this.captureFramePinned = false;
    const generation = this.initGeneration;
    const { width, height } = target;
    const topFirst = this.canvas.dataset.rendererBackend === "webgpu";
    const readback = this.renderer.readRenderTargetPixelsAsync(target, 0, 0, width, height);
    this.captureReads.set(readback, target);
    try {
      const pixels = await readback;
      if (this.disposed) throw new Error("Scene runtime disposed");
      if (generation !== this.initGeneration) throw new Error("Scene runtime restarted");
      if (!this.captureCanvas || this.captureCanvas.width !== width || this.captureCanvas.height !== height) {
        this.captureCanvas = new OffscreenCanvas(width, height);
        this.captureImageData = new ImageData(width, height);
      }
      const context = this.captureCanvas.getContext("2d");
      if (!context || !this.captureImageData) throw new Error("Unable to create scene capture canvas");
      const rowBytes = width * 4;
      const stride = pixels.length === rowBytes * height ? rowBytes : Math.ceil(rowBytes / 256) * 256;
      const destination = this.captureImageData.data;
      for (let y = 0; y < height; y++) {
        const destY = topFirst ? y : height - 1 - y;
        destination.set(pixels.subarray(y * stride, y * stride + rowBytes), destY * rowBytes);
      }
      context.putImageData(this.captureImageData, 0, 0);
      return this.captureCanvas.transferToImageBitmap();
    } finally {
      this.captureReads.delete(readback);
      if (this.captureTarget !== target) this.disposeCaptureTarget(target);
    }
  }
  private releaseCaptureTarget() {
    const target = this.captureTarget;
    this.captureTarget = null;
    this.captureFramePinned = false;
    if (target) this.disposeCaptureTarget(target);
  }
  private disposeCaptureTarget(target: THREE.RenderTarget) {
    for (const reading of this.captureReads.values()) if (reading === target) return;
    target.dispose();
  }
  private rejectPendingFrames(error: Error) {
    this.frameError = error;
    for (const pending of this.pendingFrames.splice(0)) pending.reject(error);
    this.restorePlaybackAfterFrameRequests();
  }
  private wake = () => {
    this.dirty = true;
    this.interactionPending = true;
    this.settleFrames = 12;
    this.scheduleFrame();
  };
  private controlsChanged = () => {
    this.dirty = true;
    this.interactionPending = true;
    if (!this.drawing) this.scheduleFrame();
  };
  private scheduleFrame() {
    if (!this.raf && !this.disposed && !this.hidden && this.initialized) this.raf = requestAnimationFrame(this.drawFrame);
  }
  private cancelFrame() {
    if (!this.raf) return;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }
  /** Measures of the frame being drawn; one object, reused by every frame. */
  private readonly view = {
    viewportHeight: 1, radius: 0, modelScale: 0, modelPixels: 0,
    /** How far the camera has zoomed out to the schematic, before and after checking that a schematic exists. */
    focusBlend: 0, blend: 0,
    nativeEvo: false, showLabels: false, nativeViewVisible: true,
    worldPerPixel: 0, inputWidth: 0, inputLift: 0, channelPixels: 0, channelWorld: 0,
  };
  private get venueRoadVisible() {
    return this.evoScene?.roadVisible === true;
  }
  private drawFrame = (now: number) => this.draw(now);
  private draw(now: number) {
    this.raf = 0;
    if (this.disposed || this.hidden || !this.initialized || this.deferFrame(now)) return;
    this.drawing = true;
    const snapshot = this.controller.getFrameSnapshot(now);
    this.refreshSuspensions();
    const heaveA = this.sideHeave(snapshot.a, 0), heaveB = this.sideHeave(snapshot.b, 1);
    const poseYA = this.poseElevation(snapshot.a, 0), poseYB = this.poseElevation(snapshot.b, 1);
    const firstY = this.carGroupElevation(snapshot.a, 0, poseYA, heaveA), secondY = this.carGroupElevation(snapshot.b, 1, poseYB, heaveB);
    const first = readingPose(snapshot.a), second = readingPose(snapshot.b);
    this.pose(this.groups[0], first, 0, firstY, this.carAttitude(snapshot.a, 0, heaveA));
    this.pose(this.groups[1], second, 1, secondY, this.carAttitude(snapshot.b, 1, heaveB));
    this.measureZoom(first, second);
    this.followPoses(snapshot);
    this.constrainCamera(first, second);
    if (this.dirty && !this.renderFrame(snapshot, now, first, second, heaveA, heaveB, poseYA, poseYB, firstY, secondY)) return;
    this.drawing = false;
    this.scheduleNextFrame(snapshot.playing);
  }
  /** Whether the frame-rate cap makes this frame wait; it schedules the next one when there is more to show. */
  private deferFrame(now: number): boolean {
    const current = this.controller.getSnapshot();
    if (current.seeking || this.interactionPending || this.resizePending || this.pendingFrames.length || !(now - this.lastRender < 1000 / this.fpsCap)) return false;
    if (current.playing || this.settleFrames > 0 || this.dirty) this.scheduleFrame();
    return true;
  }
  private scheduleNextFrame(playing: boolean) {
    if (!playing && !(this.settleFrames > 0) && !this.dirty) return;
    if (this.settleFrames > 0) this.settleFrames--;
    this.scheduleFrame();
  }
  private measureZoom(first: SpectatePose | null, second: SpectatePose | null) {
    const { view } = this;
    view.nativeEvo = this.venueRoadVisible;
    const schematicAvailable = this.focusLaneAvailable && !view.nativeEvo;
    view.viewportHeight = Math.max(1, this.canvas.clientHeight);
    view.radius = Math.max(0.1, this.camera.position.distanceTo(this.controls.target));
    view.modelScale = smallestAvailableModelLength(this.modelLengths, !!first, !!second) * view.viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
    view.modelPixels = view.modelScale / view.radius;
    const zoomPosition = zoomIndicatorPosition(view.modelPixels);
    if (Math.abs(zoomPosition - this.lastZoomIndicatorPosition) >= 0.01 || this.lastZoomIndicatorAvailable !== schematicAvailable) {
      this.lastZoomIndicatorPosition = zoomPosition;
      this.lastZoomIndicatorAvailable = schematicAvailable;
      this.zoomIndicator(zoomPosition, schematicAvailable);
    }
    view.focusBlend = focusZoomBlend(view.modelPixels);
    view.blend = schematicAvailable ? view.focusBlend : 0;
  }
  private sampleLane(target: THREE.Vector3, lane: Parameters<typeof sampleFocusLane>[1], side: 0 | 1, reading: SpectateReading) {
    return this.laneHasProgress[side] && reading.distance !== null
      ? sampleFocusLane(target, lane, reading.distance, "distance")
      : sampleFocusLane(target, lane, reading.time, "time");
  }
  /** Moves the camera and its target together so the target sits midway between the cars. */
  private followPoses(snapshot: SpectateSnapshot) {
    this.targetScratch.set(0, 0, 0);
    const poseCount = this.addFollowPosition(0, snapshot.a) + this.addFollowPosition(1, snapshot.b);
    if (!poseCount) return;
    this.targetScratch.multiplyScalar(1 / poseCount);
    this.deltaScratch.copy(this.targetScratch).sub(this.controls.target);
    // Replay already eases seeks. Camera lag makes moving cars surge ahead,
    // then slide backward on screen as the camera catches up.
    this.controls.target.add(this.deltaScratch);
    this.camera.position.add(this.deltaScratch);
  }
  private addFollowPosition(side: 0 | 1, reading: SpectateReading | null): 0 | 1 {
    if (!reading?.pose) return 0;
    const { blend } = this.view;
    this.positionScratch.copy(this.groups[side].position);
    if (blend > 0 && this.sampleLane(this.centerScratch, this.projectedLaneSources[side], side, reading)) this.positionScratch.lerp(this.centerScratch, blend);
    this.targetScratch.add(this.positionScratch);
    return 1;
  }
  private constrainCamera(first: SpectatePose | null, second: SpectatePose | null) {
    this.controls.update();
    this.deltaScratch.copy(this.camera.position).sub(this.controls.target);
    this.sphericalScratch.setFromVector3(this.deltaScratch);
    const headingPose = first ?? second;
    if (this.directionLock && headingPose) {
      // Lock the camera relative to the car, not the track: carry the user's orbit offset through each heading change.
      const sceneHeading = headingPose.yaw;
      if (this.lockHeading !== null) this.sphericalScratch.theta += sceneHeading - this.lockHeading;
      this.lockHeading = sceneHeading;
    }
    this.pairFitRadius = 0;
    if (first && second) this.fitPair(first, second);
    this.camera.position.setFromSpherical(this.sphericalScratch).add(this.controls.target);
    this.camera.lookAt(this.controls.target);
    // OrbitControls caches its last camera position when update() runs.  The
    // direction lock and pair-fit adjustment above move the camera afterwards;
    // synchronize that cache so the next wheel event is not mistaken for a
    // duplicate of the previous, pre-constraint position.
    this.controls.update();
    this.camera.updateMatrixWorld();
  }
  /** Backs the camera off far enough to keep both cars in frame. */
  private fitPair(first: SpectatePose, second: SpectatePose) {
    this.separationScratch.set(second.x - first.x, this.groups[1].position.y - this.groups[0].position.y, second.z - first.z).applyQuaternion(this.quaternionScratch.copy(this.camera.quaternion).invert());
    const verticalHalfTangent = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const horizontalHalfTangent = verticalHalfTangent * Math.max(this.camera.aspect, 0.25);
    const requiredDistance =
      (Math.max(Math.abs(this.separationScratch.x) / (2 * horizontalHalfTangent), Math.abs(this.separationScratch.y) / (2 * verticalHalfTangent)) + Math.abs(this.separationScratch.z) / 2) * 1.15 +
      5;
    this.pairFitRadius = requiredDistance;
    this.sphericalScratch.radius = Math.max(this.sphericalScratch.radius, requiredDistance);
  }
  /** Draws the scene and publishes its state; false when it could not, in which case the failure is already handled. */
  private renderFrame(snapshot: SpectateSnapshot, now: number, first: SpectatePose | null, second: SpectatePose | null, heaveA: readonly number[] | null, heaveB: readonly number[] | null, poseYA: number | undefined, poseYB: number | undefined, firstY: number | undefined, secondY: number | undefined): boolean {
    try {
      this.applyPendingResize();
      this.updateMarkers(first, second);
      this.clipOverlays(first, second);
      this.measureInputLines();
      this.streamScenery(first ?? second);
      this.revealCars(first, second);
      this.updateCars(snapshot, first, second);
      this.updateWheelAnimations(snapshot, heaveA, heaveB, now, this.view.nativeViewVisible);
      this.updateTrackRibbons();
      this.updateEstimatedLines();
      this.updateRacingLineDots();
      this.updatePersonalLine(this.view.nativeViewVisible);
      if (this.schematicLinesActive) this.updateSchematicLanes(snapshot);
      else {
        // Lifted catalogue cars leave trails on the replay line's height, not the heave-lifted car group.
        this.updateTrail(0, snapshot.a, this.slots[0].groundLift ? poseYA : firstY);
        this.updateTrail(1, snapshot.b, this.slots[1].groundLift ? poseYB : secondY);
      }
      this.updatePathRibbons();
      this.publishTrailCounts();
      if (!this.renderSceneOrDropVenue()) return false;
      this.publishVenueState();
      this.publishCars(snapshot, first, second);
      this.finishFrame(snapshot, now, this.publishSideStates(first, second));
      return true;
    } catch (error) {
      console.error("Spectate frame rendering failed", error);
      this.initialized = false;
      this.rejectPendingFrames(new Error("Scene rendering failed", { cause: error }));
      this.drawing = false;
      this.ready(false);
      this.error("scene.renderer-init");
      return false;
    }
  }
  private applyPendingResize() {
    // Resizing clears the drawing buffer. Keep the last frame until this
    // FPS-capped render can replace it, including during panel transitions.
    if (!this.resizePending) return;
    this.renderer.setDrawingBufferSize(this.pendingWidth, this.pendingHeight, this.pixelRatio);
    this.resizePending = false;
    this.canvas.dataset.drawingBufferSize = `${this.surface.canvas.width}x${this.surface.canvas.height}`;
  }
  private updateMarkers(first: SpectatePose | null, second: SpectatePose | null) {
    const { view } = this;
    const compactA = this.updatePositionMarker(0, first);
    const compactB = this.updatePositionMarker(1, second);
    view.showLabels = this.focusLaneAvailable ? view.focusBlend >= 0.5 : compactA || compactB;
    view.nativeViewVisible = view.nativeEvo || !view.showLabels;
    this.schematicLinesActive = view.blend > 0;
    this.markers[0].visible = view.showLabels && !!first;
    this.markers[1].visible = view.showLabels && !!second;
    this.markers[0].material.opacity = 1;
    this.markers[1].material.opacity = 1;
    this.canvas.dataset.focusLaneActive = String(this.schematicLinesActive);
    this.canvas.dataset.zoomBlend = String(view.blend);
  }
  /** Clip only the close-up overlays. Keep both cars inside the window on split comparisons. */
  private clipOverlays(first: SpectatePose | null, second: SpectatePose | null) {
    const { radius, modelScale, focusBlend, nativeEvo } = this.view;
    const headingPose = first ?? second;
    const overlayBlend = this.pairFitRadius > radius ? focusZoomBlend(modelScale / this.pairFitRadius) : focusBlend;
    this.overlayWindow.enabled = !nativeEvo && overlayBlend < 1 && !!headingPose;
    if (!this.overlayWindow.enabled || !headingPose) return;
    const other = second ?? headingPose;
    const x1 = headingPose.x - this.origin.x, x2 = other.x - this.origin.x;
    const z1 = headingPose.z - this.origin.z, z2 = other.z - this.origin.z;
    const reach = 100 / (1 - overlayBlend);
    const planes = this.overlayWindow.clippingPlanes;
    planes[0]!.constant = reach - Math.min(x1, x2);
    planes[1]!.constant = reach + Math.max(x1, x2);
    planes[2]!.constant = reach - Math.min(z1, z2);
    planes[3]!.constant = reach + Math.max(z1, z2);
  }
  private measureInputLines() {
    const { view } = this, { dataset } = this.canvas;
    view.inputWidth = focusLaneWidth(THREE.MathUtils.lerp(INPUT_LINE_WIDTH, SCHEMATIC_LINE_WIDTH, view.blend), view.modelPixels);
    view.inputLift = INPUT_LIFT_PER_CAMERA_METRE * this.sphericalScratch.radius;
    view.worldPerPixel = 2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) / (view.viewportHeight * this.camera.zoom);
    // Throttle, centre line and brake sit side by side with a 1px gap between each.
    view.channelPixels = view.inputWidth + 1;
    view.channelWorld = view.channelPixels * view.worldPerPixel * this.sphericalScratch.radius;
    dataset.schematicLineWidth = this.schematicLinesActive ? String(view.inputWidth) : "";
    dataset.schematicLaneOffset = this.schematicLinesActive ? String(SCHEMATIC_LANE_OFFSET * view.blend) : "";
    dataset.nativeViewVisible = String(view.nativeViewVisible);
    dataset.lineLayout = view.nativeViewVisible ? "recorded" : "schematic";
  }
  /** Streams scenery around the car, not the orbit target or the whole layout: distant cells never load. */
  private streamScenery(headingPose: SpectatePose | null) {
    const stream = this.evoScene?.stream;
    if (!stream) return;
    const focusX = headingPose ? headingPose.x : this.controls.target.x + this.origin.x;
    const focusZ = headingPose ? headingPose.z : this.controls.target.z + this.origin.z;
    stream.update(focusX * this.evoSceneRoot.scale.x, focusZ, false, this.camera);
  }
  /** Cuts scenery out of the view of each car; the cars themselves draw over cleared depth. */
  private revealCars(first: SpectatePose | null, second: SpectatePose | null) {
    const stream = this.evoScene?.stream;
    if (!stream) return;
    const reveal = this.revealTargets;
    reveal.length = 0;
    if (first) reveal.push(this.placeRevealPoint(0));
    if (second) reveal.push(this.placeRevealPoint(1));
    stream.reveal(this.camera.position, reveal);
  }
  private placeRevealPoint(side: 0 | 1) {
    const { position } = this.groups[side];
    const point = this.revealPoints[side];
    point.x = position.x;
    point.y = position.y - this.carLift(side);
    point.z = position.z;
    return point;
  }
  private updateCars(snapshot: SpectateSnapshot, first: SpectatePose | null, second: SpectatePose | null) {
    const { nativeEvo, showLabels, worldPerPixel } = this.view;
    this.evoSceneRoot.visible = this.venueRoadVisible;
    this.canvas.dataset.evoSceneOverview = nativeEvo ? String(showLabels) : "";
    this.selectTrackGeometry(this.evoSceneRoot.visible);
    this.groups[0].visible = !showLabels && !!first;
    this.groups[1].visible = !showLabels && !!second;
    if (this.field) {
      const drawn = this.field.update(snapshot, this.origin, worldPerPixel * this.sphericalScratch.radius);
      this.canvas.dataset.fieldCarCount = String(drawn);
    }
    this.updateCarParts(0);
    this.updateCarParts(1);
  }
  private updateCarParts(side: 0 | 1) {
    const slot = this.slots[side];
    for (const spring of slot.springs) spring.spring.group.visible = spring.rod.group.visible = this.view.nativeViewVisible && this.groups[side].visible;
    if (slot.body) slot.body.root.visible = this.carModelMode !== "hidden";
    if (slot.drivetrain) slot.drivetrain.root.visible = this.carModelMode !== "solid";
  }
  private updateTrackRibbons() {
    const { blend, viewportHeight } = this.view;
    this.edgePool.group.visible = blend < 1;
    this.edgePool.material.opacity = SCENE_PRESENTATION.trackOpacity * (1 - blend);
    if (blend < 1) updateRibbonPool(this.edgePool, this.camera, this.edgeRuns, SCENE_PRESENTATION.trackWidth, viewportHeight);
    this.gatePool.group.visible = blend < 1 && this.gateRuns.length > 0;
    this.gatePool.material.opacity = 1 - blend;
    if (this.gatePool.group.visible) updateRibbonPool(this.gatePool, this.camera, this.gateRuns, 2 * SCENE_PRESENTATION.trackWidth, viewportHeight);
    const nativeCenter = this.visibleTrackGeometry?.centerRuns;
    if (nativeCenter?.length) this.updateCenterLine(nativeCenter, true, (1 - blend) * 0.5, SCENE_PRESENTATION.trackWidth);
    else this.updateCenterLine(this.centerLineRuns, blend > 0, blend, Math.max(1, SCHEMATIC_TRACK_WIDTH * blend));
  }
  private updateCenterLine(runs: RibbonRun[], visible: boolean, opacity: number, width: number) {
    this.centerLinePool.group.visible = visible;
    this.centerLinePool.material.opacity = opacity;
    if (visible) updateRibbonPool(this.centerLinePool, this.camera, runs, width, this.view.viewportHeight);
  }
  private updateEstimatedLines() {
    const { nativeViewVisible } = this.view;
    for (let side = 0; side < this.estimatedLines.length; side++) {
      const line = this.estimatedLines[side]!;
      // Estimated opponent trajectories remain useful in schematic focus mode.
      line.visible = this.racingLine && this.estimatedLineCounts[side]! > 0;
      // The distant focus model is deliberately planar.
      line.scale.y = nativeViewVisible ? 1 : 0;
      line.position.y = nativeViewVisible ? 0 : -this.origin.y;
      this.canvas.dataset[SIDE_DATASET_KEYS[side]!.estimatedRacingLineVisible] = String(line.visible);
    }
    this.canvas.dataset.estimatedRacingLineVisible = String(this.estimatedLines.some((line) => line.visible));
  }
  private updateRacingLineDots() {
    this.racingLinePoints.visible = this.view.nativeViewVisible && this.racingLine && this.racingLinePositions.length > 0;
    if (this.racingLinePoints.visible) {
      this.dotView.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      this.dotTransform.quaternion.copy(this.camera.quaternion);
      const pixelScale = 4 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)) / this.view.viewportHeight;
      // Keep gaps between 4px dots when the circuit is viewed from farther away.
      const stride = Math.max(1, Math.ceil(this.sphericalScratch.radius * pixelScale * 4 / 3));
      this.racingLinePoints.count = Math.ceil(this.racingLinePositions.length / (3 * stride));
      for (let i = 0; i < this.racingLinePoints.count; i++) {
        this.dotTransform.position.fromArray(this.racingLinePositions, i * stride * 3);
        const depth = this.dotOffset.copy(this.dotTransform.position).sub(this.camera.position).dot(this.dotView);
        this.dotTransform.scale.setScalar(depth > this.camera.near ? depth * pixelScale : 0);
        this.dotTransform.updateMatrix();
        this.racingLinePoints.setMatrixAt(i, this.dotTransform.matrix);
      }
      this.racingLinePoints.instanceMatrix.needsUpdate = true;
    }
    this.canvas.dataset.trackRacingLineVisible = String(this.racingLinePoints.visible);
  }
  private updateSchematicLanes(snapshot: SpectateSnapshot) {
    const elements = this.camera.matrixWorld.elements;
    this.laneRight.set(elements[0], elements[1], elements[2]);
    this.laneUp.set(elements[4], elements[5], elements[6]);
    const viewX = -elements[8], viewY = -elements[9], viewZ = -elements[10];
    this.updateSchematicSide(0, snapshot.a, SCHEMATIC_LANE_OFFSET, viewX, viewY, viewZ);
    this.updateSchematicSide(1, snapshot.b, -SCHEMATIC_LANE_OFFSET, viewX, viewY, viewZ);
    if (this.trails[0]) this.trails[0].mesh.visible = false;
    if (this.trails[1]) this.trails[1].mesh.visible = false;
  }
  private updateSchematicSide(side: 0 | 1, reading: SpectateReading | null, laneOffsetPixels: number, viewX: number, viewY: number, viewZ: number) {
    const { blend, inputLift, channelPixels, channelWorld, worldPerPixel, showLabels } = this.view;
    const outputs = this.schematicLaneRuns[side], opponent = this.isOpponentSide(side);
    this.layoutFocusLanes(this.projectedLaneSources[side], outputs, laneOffsetPixels, opponent, blend, inputLift, channelPixels, channelWorld, viewX, viewY, viewZ, worldPerPixel);
    if (this.channelMode) this.layoutFocusLanes(this.channelLaneSources[side], this.channelLaneRuns[side], laneOffsetPixels, opponent, blend, inputLift, channelPixels, channelWorld, viewX, viewY, viewZ, worldPerPixel);
    const marker = this.markers[side];
    if (reading?.pose) this.sampleLane(marker.position, outputs, side, reading);
    // Keep a valid native pose visible when projected lane geometry is absent at this sample.
    marker.visible = showLabels && !!reading?.pose;
    const depth = (marker.position.x - this.camera.position.x) * viewX + (marker.position.y - this.camera.position.y) * viewY + (marker.position.z - this.camera.position.z) * viewZ;
    const size = 28 * Math.max(this.camera.near, depth) * worldPerPixel;
    marker.scale.set(size, size, 1);
  }
  /** Raises the recorded pedal lines to the height and spacing the current zoom needs. */
  private liftRecordedChannels() {
    const { inputLift, channelWorld } = this.view;
    if (this.recordedLift === inputLift && this.recordedSide === channelWorld) return;
    this.recordedLift = inputLift;
    this.recordedSide = channelWorld;
    for (const runs of this.channelLineRuns) for (const run of runs) for (const point of run) {
      const sideWorld = point.side * channelWorld;
      point.x = point.baseX + point.nx * sideWorld;
      point.y = point.baseY + point.lift * inputLift;
      point.z = point.baseZ + point.nz * sideWorld;
    }
  }
  private updatePathRibbons() {
    const schematic = this.schematicLinesActive, { inputWidth, viewportHeight } = this.view;
    const pathRuns = schematic ? this.schematicLaneRuns : this.lineRuns;
    const channelRuns = schematic ? this.channelLaneRuns : this.channelLineRuns;
    const renderedRuns = this.channelMode ? channelRuns : pathRuns;
    if (!schematic && this.channelMode) this.liftRecordedChannels();
    this.linePools[0].group.visible = !schematic;
    this.linePools[1].group.visible = !schematic;
    this.schematicLinePools[0].group.visible = schematic;
    this.schematicLinePools[1].group.visible = schematic;
    const renderedPools = schematic ? this.schematicLinePools : this.linePools;
    updateRibbonPool(renderedPools[0], this.camera, renderedRuns[0], inputWidth, viewportHeight);
    updateRibbonPool(renderedPools[1], this.camera, renderedRuns[1], inputWidth, viewportHeight);
    this.showInputWall(0, renderedRuns[0]);
    this.showInputWall(1, renderedRuns[1]);
    this.publishRenderedPathHeight(0, pathRuns[0][0]?.[0]);
    this.publishRenderedPathHeight(1, pathRuns[1][0]?.[0]);
  }
  private showInputWall(side: 0 | 1, runs: Parameters<typeof updateInputWall>[1]) {
    if (this.channelMode) updateInputWall(this.inputWalls[side], runs);
    else this.inputWalls[side].mesh.visible = false;
  }
  private publishRenderedPathHeight(side: 0 | 1, start: FocusRenderPoint | undefined) {
    const height = start ? start.baseY + this.origin.y : this.estimatedPathHeight(side);
    this.canvas.dataset[SIDE_DATASET_KEYS[side].renderedPathWorldY] = height === null ? "" : String(height);
  }
  private estimatedPathHeight(side: 0 | 1): number | null {
    const line = this.estimatedLines[side]!, position = line.geometry.getAttribute("position");
    if (!line.visible || !position.count) return null;
    return this.view.nativeViewVisible ? position.getY(0) + this.origin.y : 0;
  }
  private publishTrailCounts() {
    this.canvas.dataset.aTrailCount = String(this.trails[0]?.mesh.visible ? this.trails[0].mesh.count : 0);
    this.canvas.dataset.bTrailCount = String(this.trails[1]?.mesh.visible ? this.trails[1].mesh.count : 0);
    this.canvas.dataset.aFullTrailCount = String(this.updateFullTrail(0));
    this.canvas.dataset.bFullTrailCount = String(this.updateFullTrail(1));
  }
  /** A venue that breaks the render is dropped and the controller redraws without it; any other failure is thrown. */
  private renderSceneOrDropVenue(): boolean {
    try {
      this.renderScene();
      return true;
    } catch (error) {
      if (!this.evoSceneRoot.visible) throw error;
      this.failEvoScene("error");
      this.drawing = false;
      this.controllerChanged();
      return false;
    }
  }
  private publishVenueState() {
    const evoScene = this.evoScene;
    if (evoScene?.roadVisible && this.canvas.dataset.evoSceneVisible !== "true") {
      this.canvas.dataset.evoSceneVisible = "true";
      this.measureVenueLoad("first-road-frame", evoScene);
    }
    if (evoScene?.baseReady && evoScene.state !== "ready") {
      evoScene.state = "ready";
      evoScene.onState("ready");
    }
  }
  private publishCars(snapshot: SpectateSnapshot, first: SpectatePose | null, second: SpectatePose | null) {
    const { dataset } = this.canvas;
    dataset.aMarkerVisible = String(this.markers[0].visible);
    dataset.bMarkerVisible = String(this.markers[1].visible);
    dataset.aMarkerOpacity = String(this.markers[0].material.opacity);
    dataset.bMarkerOpacity = String(this.markers[1].material.opacity);
    dataset.aCarVisible = String(this.groups[0].visible && !!this.slots[0].body?.root.visible);
    dataset.bCarVisible = String(this.groups[1].visible && !!this.slots[1].body?.root.visible);
    this.publishCarParts(0);
    this.publishCarParts(1);
    dataset.renderCount = String(Number(dataset.renderCount ?? 0) + 1);
    dataset.renderTime = String(snapshot.time);
    this.publishPose(0, first);
    this.publishPose(1, second);
    dataset.cameraRadius = String(this.sphericalScratch.radius);
    dataset.cameraPhi = String(this.sphericalScratch.phi);
    dataset.cameraTheta = String(this.sphericalScratch.theta);
    dataset.fitRadius = String(this.fitRadius);
    this.projectPose("a", first);
    this.projectPose("b", second);
  }
  private publishCarParts(side: 0 | 1) {
    const { dataset } = this.canvas, keys = SIDE_DATASET_KEYS[side];
    const slot = this.slots[side], carVisible = this.groups[side].visible;
    dataset[keys.wheelVisibleCount] = String(carVisible ? visibleWheelCount(slot) : 0);
    dataset[keys.chassisVisible] = String(carVisible && !!slot.drivetrain?.root.visible);
    dataset[keys.suspensionVisibleCount] = String(visibleSpringCount(slot));
    this.publishBody(side, slot.body);
    dataset[keys.tireInfoVisibleCount] = String(carVisible ? visibleLabelCount(slot) : 0);
    const marker = this.markers[side];
    this.positionScratch.copy(marker.position).project(this.camera);
    dataset[keys.markerScreenX] = marker.visible ? String(this.positionScratch.x) : "";
    dataset[keys.markerScreenY] = marker.visible ? String(this.positionScratch.y) : "";
  }
  private publishBody(side: 0 | 1, body: CarBodyInstance | null) {
    const { dataset } = this.canvas, keys = SIDE_DATASET_KEYS[side];
    dataset[keys.bodyHeave] = body ? String(body.root.position.y) : "";
    dataset[keys.bodyRoll] = body ? String(body.root.rotation.x) : "";
    dataset[keys.bodyPitch] = body ? String(body.root.rotation.z) : "";
  }
  private publishPose(side: 0 | 1, pose: SpectatePose | null) {
    const { dataset } = this.canvas, keys = SIDE_DATASET_KEYS[side];
    dataset[keys.x] = pose ? String(pose.x) : "";
    dataset[keys.z] = pose ? String(pose.z) : "";
    dataset[keys.yaw] = pose ? String(pose.yaw) : "";
  }
  private sideState(side: 0 | 1, pose: SpectatePose | null) {
    if (!this.slots[side].body) return "model-unavailable";
    return pose ? "ready" : "pose-unavailable";
  }
  /** Publishes whether each car can be shown; true when that changed. */
  private publishSideStates(first: SpectatePose | null, second: SpectatePose | null): boolean {
    const { dataset } = this.canvas;
    const stateA = this.sideState(0, first);
    const stateB = this.pair.b ? this.sideState(1, second) : undefined;
    const changed = dataset.sideAState !== stateA || (stateB !== undefined && dataset.sideBState !== stateB);
    dataset.sideAState = stateA;
    if (stateB !== undefined) dataset.sideBState = stateB;
    return changed;
  }
  private finishFrame(snapshot: SpectateSnapshot, now: number, stateChanged: boolean) {
    const exactFrame = this.matchesFrameRequest(snapshot);
    if (exactFrame) {
      // Keep the exact rendered frame available across the separate capture request.
      this.renderCaptureTarget();
      this.captureFramePinned = true;
    }
    const firstRender = this.canvas.dataset.sceneRendered !== "true";
    if (firstRender) this.canvas.dataset.sceneRendered = "true";
    if (firstRender || stateChanged) this.ready(true);
    else if (exactFrame) this.flushDataset();
    this.settleRenderedFrame(snapshot);
    this.lastRender = now;
    this.interactionPending = false;
    this.dirty = this.pendingFrames[0]?.targetTime != null;
  }
  private projectPose(side: "a" | "b", pose: SpectatePose | null) {
    if (pose) this.positionScratch.copy(this.groups[side === "a" ? 0 : 1].position).project(this.camera);
    this.canvas.dataset[side === "a" ? "aScreenX" : "bScreenX"] = pose ? String(this.positionScratch.x) : "";
    this.canvas.dataset[side === "a" ? "aScreenY" : "bScreenY"] = pose ? String(this.positionScratch.y) : "";
    this.canvas.dataset[side === "a" ? "aScreenZ" : "bScreenZ"] = pose ? String(this.positionScratch.z) : "";
  }
  private createPositionMarker(label: string, token: string) {
    const texture = new THREE.CanvasTexture(new OffscreenCanvas(96, 96));
    texture.colorSpace = THREE.SRGBColorSpace;
    this.paintPositionMarker(texture, label, token);
    const marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false }));
    marker.renderOrder = 2;
    return marker;
  }
  private paintPositionMarker(texture: THREE.Texture, label: string, token: string) {
    const canvas = texture.image as OffscreenCanvas;
    const context = canvas.getContext("2d")!;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = color(token);
    context.beginPath();
    context.arc(48, 48, 34, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = color("--app-on-filled");
    context.font = resolveCssFont("700 48px var(--font-sans)");
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(label, 48, 50);
    texture.needsUpdate = true;
  }
  private updatePositionMarker(side: 0 | 1, pose: SpectatePose | null): boolean {
    const marker = this.markers[side];
    const distance = Math.max(0.1, this.camera.position.distanceTo(this.groups[side].position));
    const pixelsPerMeter = Math.max(1, this.canvas.clientHeight) / (2 * distance * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)));
    const modelPixels = this.modelLengths[side] * pixelsPerMeter;
    marker.position.copy(this.groups[side].position);
    marker.position.y += 2;
    const size = 28 / pixelsPerMeter;
    marker.scale.set(size, size, 1);
    // Offset labels in camera space, never the cars or their recorded paths.
    marker.position.addScaledVector(this.positionScratch.set(0, 1, 0).applyQuaternion(this.camera.quaternion), side === 0 ? size / 2 : -size / 2);
    this.canvas.dataset[side === 0 ? "aModelPixels" : "bModelPixels"] = String(modelPixels);
    return !!pose && modelPixels <= 32;
  }
  dispose(): Promise<void> {
    return this.disposal ??= this.disposeResources();
  }
  private async disposeResources() {
    this.disposed = true;
    this.stopEvoScene();
    this.rejectPendingFrames(new Error("Scene runtime disposed"));
    this.cancelFrame();
    this.initGeneration++;
    this.unsubscribe();
    this.controls.removeEventListener("change", this.controlsChanged);
    this.controls.dispose();
    for (let i = 0; i < this.slots.length; i++) {
      const slot = this.slots[i];
      slot.generation++;
      if (slot.body) {
        this.groups[i].remove(slot.body.root);
        slot.body.dispose();
      }
      slot.body = null;
      for (const wheel of slot.wheels) disposeWheelResource(wheel);
      slot.wheels = [];
      for (const spring of slot.springs) disposeSuspensionSpringResource(spring);
      slot.springs = [];
      slot.drivetrain?.dispose();
      slot.drivetrain = null;
      if (slot.wheelInfo) for (const label of slot.wheelInfo.labels) if (label) disposeWheelLabelResource(label);
      slot.wheelInfo = null;
      slot.config = null;
    }
    this.field?.dispose();
    this.releaseCaptureTarget();
    this.captureCanvas = null;
    this.captureImageData = null;
    disposeRibbonPool(this.edgePool);
    disposeRibbonPool(this.gatePool);
    disposeRibbonPool(this.centerLinePool);
    for (const pool of this.schematicLinePools) disposeRibbonPool(pool);
    this.racingLinePoints.geometry.dispose();
    this.racingLinePoints.dispose();
    this.racingLinePoints.material.dispose();
    this.personalLineMesh.geometry.dispose();
    this.personalLineMesh.dispose();
    this.personalLineMesh.material.dispose();
    for (const { sprite } of this.personalBanners) {
      sprite.material.map?.dispose();
      sprite.material.dispose();
    }
    for (const line of this.estimatedLines) {
      line.geometry.dispose();
      line.material.dispose();
    }
    for (const pool of this.linePools) disposeRibbonPool(pool);
    for (const wall of this.inputWalls) disposeInputWall(wall);
    for (const trail of this.trails) if (trail) disposeTireTrailResource(trail);
    for (const cached of this.fullTrails) if (cached) disposeTireTrailResource(cached.trail);
    for (const marker of this.markers) {
      marker.material.map?.dispose();
      marker.material.dispose();
    }
    await (this.rendererReset ?? this.disposeRenderer());
  }
  private async disposeRenderer() {
    if (this.captureReads.size) await Promise.allSettled(this.captureReads.keys());
    try {
      await this.rendererInit;
    } catch {
      // Three cannot dispose an uninitialized renderer after its init promise rejects.
      const backend = this.renderer.backend as typeof this.renderer.backend & { dispose?: () => void | Promise<void> };
      await backend.dispose?.();
      return;
    }
    await this.renderer.dispose();
  }
}
