import type { TrackOverlays } from "@raceiq/client-platform/canvas/track-overlays";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { GameId } from "@raceiq/shared/games/ids";
import type { PitLine, Point, TrackMapBoundaries } from "../../contracts";

/** Another car on the track, in the same coordinates as the outline. */
export interface TrackCompetitor extends Point {
  id: number;
  racePosition?: number;
  carNumber?: string;
}

export type TrackPanelProps = {
  gameId?: GameId;
  telemetry: SemanticAnalysisFrame[];
  cursorIdx: number;
  competitors?: readonly TrackCompetitor[];
  outline: Point[] | null;
  closed?: boolean;
  boundaries: TrackMapBoundaries | null;
  pitLines?: PitLine[] | null;
  sectors: { sectorStarts: number[]; sectorCount: number } | null;
  segments: { type: string; name: string; startFrac: number; endFrac: number }[] | null;
  currentFrame: SemanticAnalysisFrame | null;
  rotateWithCar: boolean;
  trackOverlays: TrackOverlays;
  mapZoom: number;
  showTrace?: boolean;
  onRotateWithCarToggle: () => void;
  onMapZoomChange: (updater: (z: number) => number) => void;
  hideSteeringOverlay?: boolean;
  weatherBottomRight?: boolean;
  className?: string;
};
