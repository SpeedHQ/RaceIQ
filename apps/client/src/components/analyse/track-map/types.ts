import type { PitLine } from "@raceiq/shared/racing/tracks/track-info";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";

export interface Point {
  x: number;
  z: number;
}

export interface TrackOverlays {
  inputs: boolean;
  segments: boolean;
  sectors: boolean;
  racingLine: boolean;
}

export type TrackOverlayKey = keyof TrackOverlays;

export const DEFAULT_TRACK_OVERLAYS: TrackOverlays = {
  inputs: false,
  segments: false,
  sectors: false,
  racingLine: false,
};

export interface TrackMapLabel extends Point {
  text: string;
}

export interface TrackMapHandle {
  updateCursor: (idx: number) => void;
}

export interface SectorBoundaries {
  sectorStarts: number[];
  sectorCount: number;
}

export interface TrackHighlight {
  startFrac: number;
  endFrac: number;
  color: "good" | "warning" | "critical";
  label: string;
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

export type TrackZoomBehavior = "default" | "zoomed" | "disabled";
export interface TrackMapProps {
  gameId?: GameId;
  telemetry: SemanticAnalysisFrame[];
  cursorIdx: number;
  outline: Point[] | null;
  closed?: boolean;
  mapLabels?: TrackMapLabel[] | null;
  boundaries: TrackMapBoundaries | null;
  pitLines?: PitLine[] | null;
  sectors: SectorBoundaries | null;
  segments: { type: string; name: string; startFrac: number; endFrac: number }[] | null;
  highlights?: TrackHighlight[] | null;
  showRaceLine?: boolean;
  showInputs?: boolean;
  showTrace?: boolean;
  rotateWithCar: boolean;
  zoom?: number;
  zoomBehavior?: TrackZoomBehavior;
}

export interface TrackTransform {
  w: number;
  h: number;
  offsetX: number;
  offsetZ: number;
  scale: number;
  minX: number;
  minZ: number;
  displayOutline: Point[];
  offW: number;
  offH: number;
}
