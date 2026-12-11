/** API shapes of AC EVO free-roam Time Attack history; see docs/plans/ac-evo-time-attack-contract.md. */
import type { FreeRoamRouteKind, TimeAttackGate, TimeAttackLeg, TimeAttackRoute, TimeAttackSector, TimeAttackSegment } from "@raceiq/game-ac-evo-metadata/racing/free-roam/types";
import type { TrackLap } from "./laps";

export type { FreeRoamRouteKind, TimeAttackGate };

export interface TimeAttackRunSummary {
  lapId: number;
  totalMs: number;
  carId: string;
  carName: string;
  /** ISO-8601 UTC lap creation time. */
  recordedAt: string;
}

export interface TimeAttackRouteSummary {
  id: string;
  name: string;
  checkpointCount: number;
  /** Road distance start to finish, metres. */
  lengthM: number;
  cornerCount: number;
  /** The route's path thinned to about one point per 20 m, for a card outline. */
  outline: { x: number; z: number }[];
  runCount: number;
  best: TimeAttackRunSummary | null;
}

export interface TimeAttackRoutesResponse {
  routes: TimeAttackRouteSummary[];
}

export interface TimeAttackRouteResponse {
  route: {
    id: string;
    name: string;
    gates: TimeAttackGate[];
    /** Driving line along the roads, world x/z, points about 5 m apart. */
    path: { x: number; z: number }[];
    /** Road edges left and right of the driving direction, one per path point, world x/y/z. */
    leftEdge: TimeAttackRoute["leftEdge"];
    rightEdge: TimeAttackRoute["rightEdge"];
    lengthM: number;
    /** Corners and straights in driving order, covering the whole path. */
    segments: TimeAttackSegment[];
    /** One per gate after the start. */
    legs: TimeAttackLeg[];
    /** Three sectors, checkpoint to checkpoint, cut at the checkpoint nearest each third of the distance; empty under three legs. */
    sectors: TimeAttackSector[];
  };
  /** The route's recorded Time Attack runs as track laps, fastest first; always empty for a sprint race. `sectorTimes` holds the route's sector times in seconds, 0 for a sector bounded by a missed checkpoint. */
  laps: TrackLap[];
}
