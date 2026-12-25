import type { PitLine, Point, TrackSectors } from "@raceiq/shared/racing/tracks/track-info";

export type TrackOutline = { points?: Point[]; pitLines?: PitLine[]} | Point[];
export interface SectorBounds { s1End: number; s2End: number }
export type SourcedTrackSectors = TrackSectors & { source?: string };

/** The game's road chart pyramid: which transparent tiles exist at each zoom level. */
export interface RoadChartIndex {
  tileM: number;
  tilePx: number;
  levels: Record<string, [number, number][]>;
}
