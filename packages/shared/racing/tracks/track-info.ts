export interface TrackInfo {
  id: string;
  name: string;
  location: string;
  country: string;
  variant: string;
  lengthKm: number;
  hasOutline: boolean;
  /** Any drawable map, including an official static SVG. */
  hasMap?: boolean;
  /** Public static map for layouts without RaceIQ centerline points. */
  mapUrl?: string | null;
  /** Aerial photo endpoint of a free-roam world; takes `minX`, `minZ`, `maxX`, `maxZ` world bounds. */
  satelliteUrl?: string | null;
  /** The game's road chart endpoint of a free-roam world; tiles are addressed with `level`, `x` and `z`. */
  roadChartUrl?: string | null;
  category?: string;
  cornersPerLap?: number | null;
  pitRoadSpeedLimitMph?: number | null;
  numberPitStalls?: number | null;
  maxCars?: number | null;
  nightLighting?: boolean | null;
  rainEnabled?: boolean | null;
  latitude?: number | null;
  longitude?: number | null;
  timeZone?: string | null;
  pitMapUrl?: string | null;
  startFinishMapUrl?: string | null;
  turnsMapUrl?: string | null;
  createdAt: string | null;
  /** Mapped corners, combined ones counted individually; null when the layout has none mapped. */
  cornerCount: number | null;
  lapCount?: number;
}

export interface Point {
  x: number;
  z: number;
}

export interface TrackSegment {
  type: "corner" | "straight";
  name: string;
  /** Official turn number for this corner (corners only). */
  number?: number;
  /** Extra official turn numbers this one entry accounts for when the detector can't split them. */
  covers?: number[];
  /** Shared by the two halves of a straight the start/finish line splits. */
  group?: string;
  direction?: "left" | "right";
  startFrac: number;
  endFrac: number;
  startIdx: number;
  endIdx: number;
}

export interface TrackSectors {
  segments: TrackSegment[];
  totalDist: number;
}

export interface TrackBoundaries {
  leftEdge: Point[];
  rightEdge: Point[];
  centerLine?: Point[];
  pitLane: Point[] | null;
  coordSystem: string;
  /** Game line when the game ships one, else the generated line. */
  raceLine?: Point[] | null;
  /** Minimum-curvature line solved from the edges. */
  generatedRaceLine?: Point[] | null;
  raceLineSource?: "game" | "generated" | null;
}

export interface PitLine { kind: "pit-road" | "merge-line"; points: Point[] }

/** Optional drawing inputs for `drawTrack`; canvas, points and `large` stay positional. */
export interface DrawTrackOptions {
  sectors?: TrackSectors | null;
  zoom?: number;
  pan?: { x: number; z: number };
  /** Source-defined sector bands; suppresses segment coloring. */
  sectorOverride?: { starts: number[] };
  sectorColors?: string[];
  /** Debug editing: label every segment individually instead of once per group. */
  perSegmentLabels?: boolean;
  /** Reference preview: emphasize matching segments and suppress other labels. */
  highlightedSegments?: readonly number[] | null;
  /** Zero-based sector preview, using the source-defined boundaries. */
  highlightedSector?: number | null;
  /** Racing line drawn over the track in the same projection as the outline. */
  racingLine?: Point[] | null;
  /** Track limits drawn under the outline, in the same projection. */
  edges?: Pick<TrackBoundaries, "leftEdge" | "rightEdge"> | null;
  pitLines?: readonly PitLine[] | null;
}
