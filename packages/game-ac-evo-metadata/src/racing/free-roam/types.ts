// Free-roam route shapes shared with browser code. Reading the routes from disk lives in ./time-attacks.

/** A Time Attack gate in world `x`/`z`; see docs/plans/ac-evo-time-attack-contract.md. */
export interface TimeAttackGate {
  kind: "start" | "checkpoint" | "finish";
  x: number;
  z: number;
  /** Metres from the gate centre to its farthest corner: the gate spans the road. */
  radius: number;
}

export interface TimeAttackRoute {
  id: string;
  name: string;
  /** Where the game places the car for the countdown. */
  spawn: { x: number; z: number };
  /** Start, checkpoints in driving order, finish. */
  gates: TimeAttackGate[];
  /** Driving line from start to finish along the roads, points about 5 m apart (inferred by the extraction; the game ships gates only). */
  path: { x: number; z: number }[];
  /**
   * Drivable road edges left and right of the driving direction, one point per `path` point, world `x`/`y`/`z`
   * with `y` the road height. Measured from the game's road surface by the extraction.
   */
  leftEdge: { x: number; y: number; z: number }[];
  rightEdge: { x: number; y: number; z: number }[];
}

/** Free-roam activities driven along a route of gates: a solo Time Attack, or a sprint race against AI. */
export type FreeRoamRouteKind = "time-attack" | "sprint-race";

/** A corner or the straight between corners, as a distance range along the route path. */
export interface TimeAttackSegment {
  kind: "corner" | "straight";
  /** Corner number along the route, from 1; absent on straights. */
  number?: number;
  direction?: "left" | "right";
  startM: number;
  endM: number;
  /** Index range into the route `path`, inclusive. */
  startIndex: number;
  endIndex: number;
}

/** The stretch from one gate to the next. */
export interface TimeAttackLeg {
  startM: number;
  endM: number;
  distanceM: number;
  /** Corners whose apex lies on this leg. */
  corners: number;
  /** Longest straight within the leg, clipped to it. */
  longestStraightM: number;
}

/** A third of the route, checkpoint to checkpoint. */
export interface TimeAttackSector {
  /** 1, 2 or 3. */
  number: number;
  /** Gate index (into `gates`) the sector starts at: 0 is the start gate. */
  fromGate: number;
  /** Gate index it ends at: the last is the finish. */
  toGate: number;
  startM: number;
  endM: number;
  startIndex: number;
  endIndex: number;
  /** Numbers of the corners in this sector. */
  corners: number[];
}
