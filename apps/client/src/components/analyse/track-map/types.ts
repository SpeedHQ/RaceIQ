import type { PitLine } from "@raceiq/shared/racing/tracks/track-info";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";

export interface Point {
  x: number;
  z: number;
}

interface TrackMapLabel extends Point {
  text: string;
}

export interface TrackMapHandle {
  updateCursor: (idx: number) => void;
}

interface SectorBoundaries {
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
/** Another car on the track, in the same coordinates as the outline. */
export interface TrackCompetitor extends Point {
  id: number;
  racePosition?: number;
  carNumber?: string;
}

export interface TrackMapSource {
  gameId?: GameId;
  telemetry: SemanticAnalysisFrame[];
  outline: Point[] | null;
  closed?: boolean;
  mapLabels?: TrackMapLabel[] | null;
  boundaries: TrackMapBoundaries | null;
  pitLines?: PitLine[] | null;
  sectors: SectorBoundaries | null;
  segments: { type: string; name: string; startFrac: number; endFrac: number }[] | null;
}

export interface TrackMapProps extends TrackMapSource {
  cursorIdx: number;
  competitors?: readonly TrackCompetitor[];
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
