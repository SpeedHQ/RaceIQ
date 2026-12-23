import type { ExperimentFocus, VersionKind } from "@raceiq/shared/racing/experiments/focus";
import type { GameId } from "@raceiq/shared/games/ids";
import type { RaceStrategy, TuneSettings } from "@raceiq/shared/racing/tuning/types";
import type { TrackProjection } from "@raceiq/scene-3d/wireframe/ScenePlacement";

export type ExperimentGameId = "acc" | "ac-evo" | "f1-2025";

export interface Experiment {
  id: number;
  seq: number;
  gameId: string;
  name: string;
  carId: string | null;
  trackId: string | null;
  carName: string | null;
  trackName: string | null;
  baseSetupPath: string | null;
  status: string;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  headVersionId: number | null;
  focus: ExperimentFocus;
  lapTarget?: number;
}

export interface ExperimentFocusEvent {
  id: number;
  experimentId: number;
  focus: ExperimentFocus;
  fromVersionId: number | null;
  note: string | null;
  createdAt: string;
}

export interface ExperimentVersion {
  id: number;
  experimentId: number;
  version: number;
  label: string;
  setupPath: string | null;
  parentVersionId: number | null;
  appliedChanges: string | null;
  driverComment: string | null;
  notes: string | null;
  engine: string | null;
  setupSnapshot: string | null;
  kind: VersionKind;
  status: string;
  createdAt: string;
  lapCount: number;
  bestLapMs: number | null;
  setupSha256?: string | null;
}

export interface ExperimentArmComparison {
  metricId: string;
  metricLabel: string;
  unit: string;
  direction: "lower-better" | "higher-better";
  a: { label: string | null; n: number; mean: number | null; min: number | null; max: number | null };
  b: { label: string | null; n: number; mean: number | null; min: number | null; max: number | null };
  deltaMean: number | null;
  ci: [number, number] | null;
  ciReliable: boolean;
  pValue: number | null;
  pValueAdjusted?: number | null;
  effectSize: number | null;
  significance: "significant" | "not-significant" | "inconclusive";
  underpowered: boolean;
  favours: "a" | "b" | null;
  reason: string | null;
}

export interface ExperimentLapMetric {
  lapId: number;
  fuelPerLap?: number;
  tyreWear?: number;
}

export interface ExperimentActionRow {
  id: number;
  experimentId: number;
  kind: string;
  inversePayload: unknown;
  undone: boolean;
  createdAt: string;
}

export interface StartExperimentRunInput {
  experimentId: number;
  versionId?: number;
  targetLaps?: number;
  allowUnknownSession?: boolean;
}

export interface CreateExperimentInput {
  gameId: ExperimentGameId;
  name: string;
  carId?: string | null;
  trackId?: string | null;
  carName?: string | null;
  trackName?: string | null;
  baseSetupPath?: string | null;
  notes?: string | null;
  focus?: ExperimentFocus;
}

export interface CatalogTune {
  id: string;
  name: string;
  author: string;
  carId: string;
  category: "circuit" | "wet" | "low-drag" | "stable" | "track-specific";
  trackId?: string;
  description: string;
  strengths: string[];
  weaknesses: string[];
  bestTracks?: string[];
  strategies?: RaceStrategy[];
  settings: TuneSettings;
  source: "community";
  sourceName: string;
  gameId: string;
}

export interface TuneUsage {
  sessions: Array<{ sessionId: number; gameId: string; createdAt: string; laps: Array<{ id: number; lapNumber: number }> }>;
  assignments: Array<{ gameId: string; carId: string; trackId: string }>;
}

export interface TuneFormCar {
  id: string;
  name: string;
  specs?: {
    topSpeedMph: number;
    hp: number;
    torque: number;
    engine: string;
    drivetrain: string;
    weightKg: number;
    displacement: number;
    aspiration: string;
    imageUrl: string;
    division: string;
  };
}

export interface GameCarOption {
  id: string;
  name: string;
  class?: string;
}

export interface Point {
  x: number;
  z: number;
}

export interface PitLine {
  kind: "pit-road" | "merge-line";
  points: Point[];
}

export interface TrackCorner {
  index: number;
  label: string;
  distanceStart: number;
  distanceEnd: number;
  minSpeedKph?: number;
  apexDistance?: number;
}

export interface TrackMapBoundaries {
  leftEdge: Point[];
  rightEdge: Point[];
  centerLine: Point[];
  raceLine?: Point[] | null;
  pitLane: Point[] | null;
  coordSystem: string;
  additionalSections?: { leftEdge: Point[]; rightEdge: Point[] }[];
}

export interface TrackOverlays {
  inputs: boolean;
  segments: boolean;
  sectors: boolean;
  racingLine: boolean;
}

export type TrackOutlineData =
  | {
      points?: Point[];
      projection?: TrackProjection | null;
      ribbonEdges?: { leftEdge: Point[]; rightEdge: Point[] } | null;
      labels?: { text: string; x: number; z: number }[];
      recorded?: boolean;
      source?: string;
      pitLines?: PitLine[];
      closed?: boolean;
    }
  | Point[];

export type WheelValues<T> = Readonly<{ fl: T; fr: T; rl: T; rr: T }>;

/** The slice of the live telemetry view the setups experience reads. */
export interface LiveTelemetryView {
  simulator: GameId;
  streamId: string;
  sequence: number;
  identity: { carId?: string; trackId?: string };
  motion: {
    speedMps?: number;
    position?: { x: number; z: number };
    attitude?: { roll: number; pitch: number; yaw: number };
    distanceM?: number;
  };
  inputs: { throttle?: number; brake?: number; steer?: number; gear?: number };
  fuel: { amount?: number };
  timing: { lapNumber?: number; currentLapS?: number };
  tires: {
    surfaceTemperatureC?: WheelValues<Readonly<Partial<Record<"representative" | "inner" | "middle" | "outer", number>>>>;
    coreTemperatureC?: WheelValues<number>;
    carcassTemperatureC?: WheelValues<Readonly<Partial<Record<"left" | "middle" | "right", number>>>>;
    wear?: WheelValues<number>;
    pressurePsi?: WheelValues<number>;
    brakeTemperatureC?: WheelValues<number>;
  };
  weather: { kind?: number; airTemperatureC?: number; trackTemperatureC?: number };
}
