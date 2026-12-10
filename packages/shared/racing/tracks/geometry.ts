/**
 * Track geometry: where each segment sits along one game's lap.
 *
 * Classification-free — a name never appears in a geometry file. Segments key
 * into `packages/shared/racing/tracks/facts.ts` by the keys in `packages/shared/racing/tracks/keys.ts`. Each game
 * digitises its own centerline, so one file exists per (track, game) pair.
 */
import type { TrackSectors } from "./sectors";

/** Where one segment sits along this game's lap. Classification-free. */
export interface GeometrySegment {
  /** `t3` / `t10-11` for corners, `s3` for the gap after turn 3. */
  key: string;
  startFrac: number;
  endFrac: number;
}

export interface TrackGeometry {
  /** Human-curated segment boundaries; generation must not redetect or replace them. */
  override?: boolean;
  sectors?: TrackSectors & { source?: string };
  segments: GeometrySegment[];
}
