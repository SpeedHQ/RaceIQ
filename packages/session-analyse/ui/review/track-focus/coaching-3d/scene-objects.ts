import * as THREE from "three";
import { roadRibbonGeometry } from "@raceiq/scene-3d/rendering/road-ribbon";
import { threeColor } from "@raceiq/scene-3d/wireframe-utils";
import type { RacingLinePhase } from "@raceiq/shared/racing/tracks/racing-line-contract";
import { type CoachTrack, nearestFinder, type PathPoint, type RoadEdges, samplePath, type ScenePath } from "./coach-path";
import type { Pt } from "../../track-map-geometry";

export const BRAKE_COLOR = "var(--status-danger)";
const APEX_COLOR = "var(--status-warning)";
export const THROTTLE_COLOR = "var(--status-success)";
export const YOUR_POINT_COLOR = "var(--app-text-secondary)";
const PHASE_COLOR: Record<RacingLinePhase, string> = { brake: BRAKE_COLOR, corner: APEX_COLOR, throttle: THROTTLE_COLOR, full: THROTTLE_COLOR };

const ROAD_COLOR = 0x34373c;
const VERGE_COLOR = 0x17191b;
const ROAD_EDGE_COLOR = 0xd6d8db;

/** Frees the geometry and materials of everything under `root`, and empties it. */
export function clearObjects(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    object.geometry.dispose();
    for (const material of [object.material].flat()) material.dispose();
  });
  root.clear();
}

const ghost = (color: THREE.ColorRepresentation, opacity: number) =>
  new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: opacity < 1, opacity, depthWrite: opacity === 1 });

function band(a: readonly PathPoint[], b: readonly PathPoint[], lift: number, material: THREE.Material): THREE.Mesh {
  const positions = new Float32Array(a.length * 6);
  a.forEach((point, i) => positions.set([point.x, point.y + lift, point.z, b[i]!.x, b[i]!.y + lift, b[i]!.z], i * 6));
  return new THREE.Mesh(roadRibbonGeometry(positions), material);
}

const VERGE_WIDTH_M = 13;
const EDGE_LINE_WIDTH_M = 0.45;
/** Edge points closer than this belong to the same bit of edge; their jitter says nothing about free space. */
const SAME_EDGE_M = 2;

/**
 * Unit directions pointing away from the road along `edge`. Points with the same index can sit far from opposite each
 * other in a hairpin, so the outer side is decided once for the whole edge.
 */
function outwardDirections(edge: readonly PathPoint[], other: readonly PathPoint[]): Pt[] {
  const last = edge.length - 1;
  const closed = edge[0] === edge[last];
  const neighbour = (at: number) => edge[closed ? (at + last) % last : Math.min(last, Math.max(0, at))]!;
  let towardsRoad = 0;
  const directions = edge.map((point, i) => {
    const before = neighbour(i - 1), after = neighbour(i + 1), across = other[i]!;
    const run = Math.hypot(after.x - before.x, after.z - before.z) || 1;
    const x = (before.z - after.z) / run, z = (after.x - before.x) / run;
    towardsRoad += x * (across.x - point.x) + z * (across.z - point.z);
    return { x, z };
  });
  return towardsRoad > 0 ? directions.map(({ x, z }) => ({ x: -x, z: -z })) : directions;
}

const movedPoint = ({ x, y, z }: PathPoint, direction: Pt, metres: number): PathPoint => ({ x: x + direction.x * metres, y, z: z + direction.z * metres });

/**
 * The outer side of the ground beside `edge`: up to 13 m out, less where the road bends back or another part of
 * the lap runs close by. Each point stays nearer to its own spot on the edge than to any other, so the ground never folds onto a road.
 */
export function vergeEdge(edge: readonly PathPoint[], other: readonly PathPoint[], outward = outwardDirections(edge, other)): PathPoint[] {
  return edge.map((point, i) => {
    const out = outward[i]!;
    let reach = VERGE_WIDTH_M;
    for (const side of [edge, other]) {
      for (const { x, z } of side) {
        const dx = x - point.x, dz = z - point.z;
        const ahead = dx * out.x + dz * out.z;
        const squared = dx * dx + dz * dz;
        if (ahead > 0 && squared > SAME_EDGE_M ** 2) reach = Math.min(reach, squared / (2 * ahead));
      }
    }
    return movedPoint(point, out, reach);
  });
}

export function createRoad({ left, right }: RoadEdges): THREE.Group {
  const road = new THREE.Group();
  const lit = (color: number) => new THREE.MeshLambertMaterial({ color, side: THREE.DoubleSide });
  road.add(band(left, right, 0, lit(ROAD_COLOR)));
  for (const [edge, other] of [[left, right], [right, left]] as const) {
    const outward = outwardDirections(edge, other);
    const lineInside = edge.map((point, i) => movedPoint(point, outward[i]!, -EDGE_LINE_WIDTH_M));
    road.add(band(edge, lineInside, 0.04, ghost(ROAD_EDGE_COLOR, 1)), band(vergeEdge(edge, other, outward), edge, -0.06, lit(VERGE_COLOR)));
  }
  return road;
}

function lineRibbon({ points }: ScenePath, width: number, lift: number, colorAt: (index: number) => THREE.Color): THREE.Mesh {
  const left: PathPoint[] = [], right: PathPoint[] = [];
  const colors = new Float32Array(points.length * 6);
  points.forEach((point, i) => {
    const from = points[Math.max(0, i - 1)]!, to = points[Math.min(points.length - 1, i + 1)]!;
    const run = Math.hypot(to.x - from.x, to.z - from.z) || 1;
    const x = ((from.z - to.z) / run) * (width / 2), z = ((to.x - from.x) / run) * (width / 2);
    left.push({ x: point.x + x, y: point.y, z: point.z + z });
    right.push({ x: point.x - x, y: point.y, z: point.z - z });
    const { r, g, b } = colorAt(i);
    colors.set([r, g, b, r, g, b], i * 6);
  });
  // Both lines lie on the road; pull them towards the camera instead of lifting them off it.
  const mesh = band(left, right, lift, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  mesh.geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return mesh;
}

export function createLines({ target, driven }: CoachTrack, width: { driven: number; target: number }, lift: number): THREE.Group {
  const lines = new THREE.Group();
  if (driven) {
    const color = threeColor("var(--app-accent)");
    lines.add(lineRibbon(driven, width.driven, lift, () => color));
  }
  lines.add(lineRibbon(target, width.target, lift + 0.04, (i) => threeColor(PHASE_COLOR[target.phase[i]!])));
  return lines;
}

/** The checkered start line across the road. */
export function createStartLine(track: CoachTrack, columns: number, rows: number, lift: number): THREE.Mesh | null {
  if (!track.edges) return null;
  const { left, right, dirX, dirZ } = acrossRoad(track.edges, samplePath(track.target, 0));
  const cell = left.distanceTo(right) / columns;
  const across = right.clone().sub(left).divideScalar(columns);
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const first = positions.length / 3;
      const shade = (row + column) % 2 ? 0.02 : 1;
      for (const [r, c] of [[row, column], [row, column + 1], [row + 1, column], [row + 1, column + 1]] as const) {
        const along = (r - rows / 2) * cell;
        positions.push(left.x + across.x * c + dirX * along, left.y + across.y * c + lift, left.z + across.z * c + dirZ * along);
        colors.push(shade, shade, shade);
      }
      indices.push(first, first + 1, first + 2, first + 1, first + 3, first + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }));
}

function acrossRoad(edges: RoadEdges, at: ReturnType<typeof samplePath>) {
  const edgePoint = (edge: PathPoint[]) => {
    const { x, z } = edge[nearestFinder(edge)(at.x, at.z)]!;
    return new THREE.Vector3(x, at.y, z);
  };
  return { left: edgePoint(edges.left), right: edgePoint(edges.right), dirX: at.dirX, dirZ: at.dirZ };
}

/** A gate across the road at one distance. The driver's own points are fainter and lower than the ones to aim for. */
export function createGate(track: CoachTrack & { edges: RoadEdges }, distance: number, color: string, height: number, own: boolean): THREE.Group {
  const paint = threeColor(color);
  const { left, right, dirX, dirZ } = acrossRoad(track.edges, samplePath(track.target, distance));
  const up = new THREE.Vector3(0, height, 0);
  const leftTop = left.clone().add(up), rightTop = right.clone().add(up);
  const flat = ({ x, y, z }: THREE.Vector3, along: number) => ({ x: x + dirX * along, y, z: z + dirZ * along });
  const gate = new THREE.Group();
  gate.add(band([left, right], [leftTop, rightTop], 0, ghost(paint, own ? 0.07 : 0.3)));
  gate.add(band([flat(left, -0.5), flat(right, -0.5)], [flat(left, 0.5), flat(right, 0.5)], 0.1, ghost(paint, own ? 0.4 : 0.95)));
  const thickness = own ? 0.07 : 0.16;
  for (const [from, to] of [[left, leftTop], [right, rightTop], [leftTop, rightTop]] as const) {
    const post = new THREE.Mesh(new THREE.CylinderGeometry(thickness, thickness, from.distanceTo(to), 8), ghost(paint, own ? 0.65 : 1));
    post.position.copy(from).lerp(to, 0.5);
    post.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), to.clone().sub(from).normalize());
    gate.add(post);
  }
  return gate;
}

/** Colors the road between the driver's point and the one to aim for. */
export function createZone(track: CoachTrack & { edges: RoadEdges }, a: number, b: number, color: string): THREE.Mesh {
  const from = Math.min(a, b), to = Math.max(a, b);
  const steps = Math.max(1, Math.ceil((to - from) / 4));
  const nearestLeft = nearestFinder(track.edges.left), nearestRight = nearestFinder(track.edges.right);
  const left: PathPoint[] = [], right: PathPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const at = samplePath(track.target, from + ((to - from) * i) / steps);
    left.push(track.edges.left[nearestLeft(at.x, at.z)]!);
    right.push(track.edges.right[nearestRight(at.x, at.z)]!);
  }
  return band(left, right, 0.08, ghost(threeColor(color), 0.2));
}

export function createApexMark(track: CoachTrack, distance: number): THREE.Mesh {
  const { x, y, z } = samplePath(track.target, distance);
  const mark = new THREE.Mesh(new THREE.SphereGeometry(0.7, 16, 12), new THREE.MeshBasicMaterial({ color: threeColor(APEX_COLOR) }));
  mark.position.set(x, y + 0.7, z);
  return mark;
}
