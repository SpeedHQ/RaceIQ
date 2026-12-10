import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gameAssetsDir } from "@raceiq/shared/platform/runtime/data-paths";
import { AC_EVO_FREE_ROAM_MAPS, type AcEvoFreeRoamMap } from "../tracks/catalogs/ac-evo";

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
}

/** Free-roam activities driven along a route of gates: a solo Time Attack, or a sprint race against AI. */
export type FreeRoamRouteKind = "time-attack" | "sprint-race";
export const FREE_ROAM_ROUTE_KINDS: readonly FreeRoamRouteKind[] = ["time-attack", "sprint-race"];

const routesByMap = new Map<string, readonly TimeAttackRoute[]>();

/** Routes of one activity the game ships for a free-roam map, read once from its extracted asset. */
export function getAcEvoFreeRoamRoutes(map: AcEvoFreeRoamMap, kind: FreeRoamRouteKind): readonly TimeAttackRoute[] {
  const key = `${map.key}:${kind}`;
  let routes = routesByMap.get(key);
  if (!routes) {
    // Shipped asset written by the extractions repo's validated export, not user input.
    const asset: { routes: TimeAttackRoute[] } = JSON.parse(readFileSync(resolve(gameAssetsDir("ac-evo"), kind === "time-attack" ? map.timeAttacks : map.sprintRaces), "utf8"));
    routes = asset.routes;
    routesByMap.set(key, routes);
  }
  return routes;
}

/** Every route the game ships for a free-roam map, Time Attack and sprint race alike; route ids are unique across both. */
export function getAllAcEvoFreeRoamRoutes(map: AcEvoFreeRoamMap): readonly TimeAttackRoute[] {
  return FREE_ROAM_ROUTE_KINDS.flatMap((kind) => getAcEvoFreeRoamRoutes(map, kind));
}

/** The route and activity a recorded run was matched to, by the map key and route id stored with it. */
export function findAcEvoFreeRoamRoute(mapKey: string, routeId: string): { map: AcEvoFreeRoamMap; kind: FreeRoamRouteKind; route: TimeAttackRoute } | undefined {
  const map = AC_EVO_FREE_ROAM_MAPS.find((entry) => entry.key === mapKey);
  if (!map) return undefined;
  for (const kind of FREE_ROAM_ROUTE_KINDS) {
    const route = getAcEvoFreeRoamRoutes(map, kind).find((entry) => entry.id === routeId);
    if (route) return { map, kind, route };
  }
  return undefined;
}

/** One frame of a run: world position and the game's run timer. */
export interface TimeAttackPathPoint {
  x: number;
  z: number;
  timeMs: number;
}

export interface TimeAttackRunMatch {
  route: TimeAttackRoute;
  /** Run timer at each checkpoint; null when the car never came near it. */
  splitsMs: (number | null)[];
}

/** The game spawns the car on the route's spawn; allow for it rolling before the timer starts. */
const SPAWN_TOLERANCE_M = 30;
/** Slack beyond the gate's half-width for a car running wide through it. */
const GATE_MARGIN_M = 15;

const distance = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z);

/** A grid start reaches the start gate within this much run time. */
const GRID_START_MS = 30_000;

/** The route whose start gate the car crosses first, early in the run: a race started from a grid slot behind the spawn. */
function routeByStartGate(routes: readonly TimeAttackRoute[], path: readonly TimeAttackPathPoint[]): TimeAttackRoute | undefined {
  for (const point of path) {
    if (point.timeMs > GRID_START_MS) return undefined;
    const route = routes.find(({ gates: [start] }) => start !== undefined && distance(start, point) <= start.radius + GATE_MARGIN_M);
    if (route) return route;
  }
  return undefined;
}

/**
 * Identify a finished run's route from where it started and time its checkpoints. The run starts at the
 * route's spawn (a Time Attack) or, when it started from a grid slot away from the spawn (a sprint race),
 * at its start gate. A checkpoint's split is the timer at the car's closest approach during its first
 * pass after the previous one.
 */
export function matchTimeAttackRun(routes: readonly TimeAttackRoute[], path: readonly TimeAttackPathPoint[]): TimeAttackRunMatch | null {
  const first = path[0];
  const route = first && (routes.find((candidate) => distance(candidate.spawn, first) <= SPAWN_TOLERANCE_M) ?? routeByStartGate(routes, path));
  if (!route) return null;
  let from = 0;
  const splitsMs = route.gates.filter((gate) => gate.kind === "checkpoint").map((gate) => {
    const reach = gate.radius + GATE_MARGIN_M;
    let index = from;
    while (index < path.length && distance(gate, path[index]!) > reach) index++;
    if (index === path.length) return null;
    // Closest approach while the car stays within reach: the game repeats packets at one position,
    // so stopping at the first frame that is not closer would time the gate where the pass began.
    let closest = index;
    for (let next = index + 1; next < path.length && distance(gate, path[next]!) <= reach; next++) {
      if (distance(gate, path[next]!) < distance(gate, path[closest]!)) closest = next;
    }
    from = closest;
    return path[closest]!.timeMs;
  });
  return { route, splitsMs };
}

/**
 * A run's sector times in seconds, timed by the checkpoints that bound each route sector: the run timer
 * is 0 at the start, `totalMs` at the finish and the checkpoint split between. A sector bounded by a
 * missed checkpoint is 0.
 */
export function runSectorTimes(route: TimeAttackRoute, splitsMs: readonly (number | null)[], totalMs: number): number[] {
  const finishGate = route.gates.length - 1;
  const timerAt = (gate: number) => gate === 0 ? 0 : gate === finishGate ? totalMs : splitsMs[gate - 1] ?? null;
  return timeAttackRouteFacts(route).sectors.map(({ fromGate, toGate }) => {
    const from = timerAt(fromGate), to = timerAt(toGate);
    return from === null || to === null ? 0 : (to - from) / 1000;
  });
}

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

export interface TimeAttackRouteFacts {
  lengthM: number;
  segments: TimeAttackSegment[];
  /** One per gate after the start: start → checkpoint 1, …, last checkpoint → finish. */
  legs: TimeAttackLeg[];
  sectors: TimeAttackSector[];
}

const SECTOR_COUNT = 3;

/** Curvature at a point is the heading change over this much road either side of it. */
const CURVE_CHORD_M = 15;
/** Curvature is averaged over this much road either side, so one kink in the road data does not split a turn. */
const CURVE_SMOOTH_M = 15;
/** A bend tighter than this radius starts a corner, which lasts until the road opens wider than the exit radius or turns the other way. */
const CORNER_ENTER_RADIUS_M = 200;
const CORNER_EXIT_RADIUS_M = 350;
/** Same-direction bends this close together are one turn: curvature dips mid-corner without the road straightening. */
const CORNER_MERGE_M = 50;
/** A corner turns at least this much in total (about 15°); less is a kink in a straight. */
const CORNER_MIN_TURN_RAD = 0.26;
/** A straight shorter than this is not a straight: the corners either side of it share it, meeting halfway; at the route ends, the corner takes it. */
const MIN_STRAIGHT_M = 50;

interface CornerRegion {
  start: number;
  end: number;
  /** Signed turn, radians: positive turns right on the north-up map (world z grows down it). */
  turn: number;
}

/**
 * Corners of an open road route from its curvature. The circuit detector (`detectCornerRegions`) is
 * tuned for closed race tracks and trims each corner to its core, which splits one road bend into
 * corner + straight + corner; roads need whole turns, merged across mid-corner curvature dips.
 */
function roadCorners(path: readonly { x: number; z: number }[], along: readonly number[]): CornerRegion[] {
  const count = path.length;
  const heading = (from: number, to: number) => Math.atan2(path[to]!.z - path[from]!.z, path[to]!.x - path[from]!.x);
  const curvature = new Float64Array(count);
  let back = 0;
  let ahead = 0;
  for (let index = 0; index < count; index++) {
    while (along[index]! - along[back]! > CURVE_CHORD_M) back++;
    while (ahead < count - 1 && along[ahead]! - along[index]! < CURVE_CHORD_M) ahead++;
    if (back === index || ahead === index) continue;
    let turn = heading(index, ahead) - heading(back, index);
    turn -= Math.round(turn / (2 * Math.PI)) * 2 * Math.PI;
    // The two chord headings are the tangents at their midpoints, half the window apart.
    curvature[index] = turn / ((along[ahead]! - along[back]!) / 2);
  }
  const smooth = Array.from(curvature, (_, index) => {
    let from = index;
    while (from > 0 && along[index]! - along[from - 1]! <= CURVE_SMOOTH_M) from--;
    let to = index;
    while (to < count - 1 && along[to + 1]! - along[index]! <= CURVE_SMOOTH_M) to++;
    let sum = 0;
    for (let other = from; other <= to; other++) sum += curvature[other]!;
    return sum / (to - from + 1);
  });

  const regions: CornerRegion[] = [];
  for (let index = 0; index < count; index++) {
    if (Math.abs(smooth[index]!) < 1 / CORNER_ENTER_RADIUS_M) continue;
    const sign = Math.sign(smooth[index]!);
    let start = index;
    while (start > 0 && smooth[start - 1]! * sign > 1 / CORNER_EXIT_RADIUS_M) start--;
    let end = index;
    while (end < count - 1 && smooth[end + 1]! * sign > 1 / CORNER_EXIT_RADIUS_M) end++;
    let turn = 0;
    for (let at = start + 1; at <= end; at++) turn += smooth[at]! * (along[at]! - along[at - 1]!);
    const previous = regions.at(-1);
    if (previous && Math.sign(previous.turn) === sign && along[start]! - along[previous.end]! <= CORNER_MERGE_M) {
      previous.end = end;
      previous.turn += turn;
    } else regions.push({ start, end, turn });
    index = end;
  }
  return regions.filter((region) => Math.abs(region.turn) >= CORNER_MIN_TURN_RAD);
}

const factsByRoute = new WeakMap<TimeAttackRoute, TimeAttackRouteFacts>();

/** Length, corners and straights of a route, and the same per gate-to-gate leg (generated from the path, like a circuit's fallback segments). */
export function timeAttackRouteFacts(route: TimeAttackRoute): TimeAttackRouteFacts {
  const cached = factsByRoute.get(route);
  if (cached) return cached;
  const { path, gates } = route;
  const along = [0];
  for (let index = 1; index < path.length; index++) along.push(along[index - 1]! + distance(path[index - 1]!, path[index]!));
  const lengthM = along.at(-1) ?? 0;
  const indexAt = (metres: number) => {
    const found = along.findIndex((value) => value >= metres);
    return found < 0 ? path.length - 1 : found;
  };

  const regions = roadCorners(path, along).map(({ start, end, turn }) => ({
    direction: turn > 0 ? ("right" as const) : ("left" as const),
    startM: along[start]!,
    endM: along[end]!,
    apexM: (along[start]! + along[end]!) / 2,
  }));
  regions.forEach((corner, index) => {
    const next = regions[index + 1];
    if (index === 0 && corner.startM < MIN_STRAIGHT_M) corner.startM = 0;
    if (next && next.startM - corner.endM < MIN_STRAIGHT_M) {
      corner.endM = (corner.endM + next.startM) / 2;
      next.startM = corner.endM;
    }
    if (!next && lengthM - corner.endM < MIN_STRAIGHT_M) corner.endM = lengthM;
  });

  const segments: TimeAttackSegment[] = [];
  const range = (startM: number, endM: number) => ({ startM, endM, startIndex: indexAt(startM), endIndex: indexAt(endM) });
  let cursor = 0;
  regions.forEach((corner, index) => {
    if (corner.startM > cursor) segments.push({ kind: "straight", ...range(cursor, corner.startM) });
    segments.push({ kind: "corner", number: index + 1, direction: corner.direction, ...range(Math.max(cursor, corner.startM), corner.endM) });
    cursor = corner.endM;
  });
  if (cursor < lengthM) segments.push({ kind: "straight", ...range(cursor, lengthM) });

  // Each gate sits where the path passes closest to it, searching forward from the previous gate.
  let from = 0;
  const gateM = gates.map((gate) => {
    let best = from;
    for (let index = from; index < path.length; index++) if (distance(path[index]!, gate) < distance(path[best]!, gate)) best = index;
    from = best;
    return along[best] ?? 0;
  });
  const legs = gateM.slice(1).map((endM, index) => {
    const startM = gateM[index]!;
    const straights = segments
      .filter((segment) => segment.kind === "straight")
      .map((segment) => Math.min(endM, segment.endM) - Math.max(startM, segment.startM));
    return {
      startM,
      endM,
      distanceM: endM - startM,
      corners: regions.filter((corner) => corner.apexM >= startM && corner.apexM < endM).length,
      longestStraightM: Math.max(0, ...straights),
    };
  });

  // Sectors run checkpoint to checkpoint, so a run's splits time them: each cut is the checkpoint
  // nearest a third of the start-to-finish distance, every sector keeping at least one leg.
  const lastGate = gateM.length - 1;
  const cuts = [0];
  for (let sector = 1; sector < SECTOR_COUNT; sector++) {
    const target = gateM[0]! + ((gateM[lastGate]! - gateM[0]!) * sector) / SECTOR_COUNT;
    let best = cuts.at(-1)! + 1;
    for (let gate = best; gate <= lastGate - (SECTOR_COUNT - sector); gate++) {
      if (Math.abs(gateM[gate]! - target) < Math.abs(gateM[best]! - target)) best = gate;
    }
    cuts.push(best);
  }
  cuts.push(lastGate);
  const sectors = lastGate < SECTOR_COUNT ? [] : cuts.slice(1).map((toGate, index) => {
    const fromGate = cuts[index]!;
    const startM = gateM[fromGate]!;
    const endM = gateM[toGate]!;
    return {
      number: index + 1,
      fromGate,
      toGate,
      startM,
      endM,
      startIndex: indexAt(startM),
      endIndex: indexAt(endM),
      corners: segments.flatMap((segment) => (segment.number !== undefined && segment.startM >= startM && segment.startM < endM ? [segment.number] : [])),
    };
  });

  const facts = { lengthM, segments, legs, sectors };
  factsByRoute.set(route, facts);
  return facts;
}
