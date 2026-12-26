import * as THREE from "three";

/** Triangles joined by shared corners, such as one tyre, rim or endplate. */
interface CarPiece {
  /** World positions of the mesh the piece belongs to. */
  positions: Float32Array;
  corners: number[];
  box: THREE.Box3;
}

/** Corners closer than a tenth of a millimetre are the same point; seams in the texture split them. */
const WELD = 1e4;
const GRID = 2 ** 17;
/** Share of a piece that must lie inside a region to belong to it. */
const INSIDE = 0.9;
/** Pieces shorter than this share of their region's diagonal are bolts and clips. */
const SPECK = 0.12;
/** Whole pieces must span this share of the region's length and width to stand for it. */
const FILLED = 0.5;
const CREASE_DEGREES = 32;

function worldPositions(mesh: THREE.Mesh): Float32Array {
  const source = mesh.geometry.getAttribute("position");
  const positions = new Float32Array(source.count * 3);
  const point = new THREE.Vector3();
  for (let i = 0; i < source.count; i++) point.fromBufferAttribute(source, i).applyMatrix4(mesh.matrixWorld).toArray(positions, i * 3);
  return positions;
}

function meshPieces(mesh: THREE.Mesh, positions: Float32Array): CarPiece[] {
  const index = mesh.geometry.getIndex();
  const count = index ? index.count : positions.length / 3;
  const corner = (i: number) => (index ? index.getX(i) : i);
  const welded = new Map<number, number>();
  const parent: number[] = [];
  const cell = (value: number) => Math.round(value * WELD) + GRID / 2;
  const find = (id: number) => {
    while (parent[id] !== id) id = parent[id] = parent[parent[id]!]!;
    return id;
  };
  const node = (vertex: number) => {
    const key = (cell(positions[vertex * 3]!) * GRID + cell(positions[vertex * 3 + 1]!)) * GRID + cell(positions[vertex * 3 + 2]!);
    let id = welded.get(key);
    if (id === undefined) {
      id = parent.push(parent.length) - 1;
      welded.set(key, id);
    }
    return find(id);
  };
  const first = new Int32Array(count / 3);
  for (let i = 0; i < count; i += 3) {
    const a = node(corner(i));
    parent[node(corner(i + 1))] = a;
    parent[node(corner(i + 2))] = a;
    first[i / 3] = a;
  }
  const point = new THREE.Vector3();
  const pieces = new Map<number, CarPiece>();
  for (let i = 0; i < count; i += 3) {
    const id = find(first[i / 3]!);
    let piece = pieces.get(id);
    if (!piece) pieces.set(id, piece = { positions, corners: [], box: new THREE.Box3() });
    for (let j = i; j < i + 3; j++) {
      piece.corners.push(corner(j));
      piece.box.expandByPoint(point.fromArray(positions, corner(j) * 3));
    }
  }
  return [...pieces.values()];
}

export function carPieces(root: THREE.Object3D): CarPiece[] {
  const pieces: CarPiece[] = [];
  const shared = new Map<THREE.BufferAttribute | THREE.InterleavedBufferAttribute, { matrix: THREE.Matrix4; positions: Float32Array }[]>();
  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    // Primitives of one mesh share a position buffer.
    const source = mesh.geometry.getAttribute("position");
    const placed = shared.get(source) ?? [];
    let match = placed.find(({ matrix }) => matrix.equals(mesh.matrixWorld));
    if (!match) {
      match = { matrix: mesh.matrixWorld, positions: worldPositions(mesh) };
      shared.set(source, [...placed, match]);
    }
    pieces.push(...meshPieces(mesh, match.positions));
  });
  return pieces;
}

/** The part of a polygon on the inner side of one face of the region. */
function clipPolygon(polygon: readonly THREE.Vector3[], axis: 0 | 1 | 2, limit: number, sign: 1 | -1): THREE.Vector3[] {
  const depth = (point: THREE.Vector3) => (limit - point.getComponent(axis)) * sign;
  return polygon.flatMap((point, i) => {
    const next = polygon[(i + 1) % polygon.length]!;
    const here = depth(point);
    const there = depth(next);
    const kept = here >= 0 ? [point] : [];
    return here >= 0 === there >= 0 ? kept : [...kept, point.clone().lerp(next, here / (here - there))];
  });
}

function clipTriangle(triangle: THREE.Vector3[], region: THREE.Box3): THREE.Vector3[] {
  let polygon = triangle;
  for (const axis of [0, 1, 2] as const) {
    polygon = clipPolygon(polygon, axis, region.max.getComponent(axis), 1);
    polygon = clipPolygon(polygon, axis, region.min.getComponent(axis), -1);
  }
  return polygon.slice(2).flatMap((point, i) => [polygon[0]!, polygon[i + 1]!, point]);
}

const cornerPoint = ({ positions }: CarPiece, corner: number) => new THREE.Vector3().fromArray(positions, corner * 3);

function mostlyInside(piece: CarPiece, region: THREE.Box3): boolean {
  const inside = piece.corners.filter((corner) => region.containsPoint(cornerPoint(piece, corner)));
  return inside.length >= piece.corners.length * INSIDE;
}

function fillRegion(pieces: readonly CarPiece[], size: THREE.Vector3): boolean {
  const found = pieces.reduce((all, { box }) => all.union(box), new THREE.Box3()).getSize(new THREE.Vector3());
  return found.x >= size.x * FILLED && found.z >= size.z * FILLED;
}

function wholeTriangles(pieces: readonly CarPiece[]): Float32Array {
  const out: number[] = [];
  for (const { positions, corners } of pieces) for (const corner of corners) out.push(positions[corner * 3]!, positions[corner * 3 + 1]!, positions[corner * 3 + 2]!);
  return Float32Array.from(out);
}

function cutTriangles(pieces: readonly CarPiece[], region: THREE.Box3): Float32Array {
  const out: number[] = [];
  for (const piece of pieces) {
    for (let i = 0; i < piece.corners.length; i += 3) {
      const triangle = piece.corners.slice(i, i + 3).map((corner) => cornerPoint(piece, corner));
      for (const { x, y, z } of clipTriangle(triangle, region)) out.push(x, y, z);
    }
  }
  return Float32Array.from(out);
}

/** World positions of the triangles that make up a region: whole pieces, or a clean cut through the car when they do not fill it. */
export function regionTriangles(pieces: readonly CarPiece[], region: THREE.Box3): Float32Array {
  const size = region.getSize(new THREE.Vector3());
  const smallest = size.length() * SPECK;
  const near = pieces.filter(({ box }) => box.intersectsBox(region) && box.min.distanceTo(box.max) >= smallest);
  const whole = near.filter((piece) => mostlyInside(piece, region));
  return fillRegion(whole, size) ? wholeTriangles(whole) : cutTriangles(near, region);
}

/** The region itself, for parts the car model does not contain. */
export function regionBlock(region: THREE.Box3): Float32Array {
  const size = region.getSize(new THREE.Vector3());
  const center = region.getCenter(new THREE.Vector3());
  const block = new THREE.BoxGeometry(size.x, size.y, size.z).toNonIndexed();
  return block.translate(center.x, center.y, center.z).getAttribute("position").array as Float32Array;
}

export interface PartShape { root: THREE.Group; bounds: THREE.Box3; dispose(): void }

export function createPartShape(triangles: Float32Array, fill: THREE.Material, line: THREE.Material): PartShape {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(triangles, 3));
  geometry.computeVertexNormals();
  const edges = new THREE.EdgesGeometry(geometry, CREASE_DEGREES);
  const root = new THREE.Group();
  root.add(new THREE.Mesh(geometry, fill), new THREE.LineSegments(edges, line));
  return { root, bounds: new THREE.Box3().setFromArray(triangles), dispose() { geometry.dispose(); edges.dispose(); } };
}
