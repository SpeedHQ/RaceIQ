import { endianness } from "node:os";
import { meshBounds, treeMeshBounds, type MeshBounds } from "./mesh";
import { drivingCorridor } from "./driving";
import { isSharedSceneryMesh, isSharedTreeMesh, type TrackScene } from "./layouts";
import { compose, identity, matrix, transform, type Matrix } from "./scene-transform";
import type { WorldRect } from "./satellite";
import { archiveScenePath, block, fields } from "./scene-wire";

const worldScene = "content/tracks/brands_hatch/brands_hatch.scene";
const indyScene = "content/tracks/brands_hatch/containers/layout_indy.scene";
const meshRoot = "content/tracks/brands_hatch/static_meshes/";
const indyDriving = {
  idealLine: "content/tracks/brands_hatch/layouts/layout_indy.ideal_line.aisplinedata",
  pitLane: "content/tracks/brands_hatch/layouts/layout_indy.pitlane.aisplinedata",
};
const indySceneryScene = /^content\/tracks\/brands_hatch\/containers\/(?:big_screens|box_drawers|box_race_3|fire_extinguisher)\.scene$/;
const streamedCellSize = 64;
// A complete world is drawn whole, never streamed around a car, so larger cells only save draws and requests.
const completeCellSize = 512;
const littleEndian = endianness() === "LE";

// mesh_65 is the painted concrete section on the Indy racing line.
const indyRoad = /^(?:asph_(?:mid_[124]|new_[156])|layout_indy\/asph_mid_01[5-8]|mesh_65)\.mesh$/;
const baseSurfaces = [
  // Shared root scene contains both layouts. Keep the Indy approach and pit apron.
  /^(?:asph4_(?:[1589]|10)|asph_mid_(?:10|14)|asph_new_2|asph_out|asph_pits(?:_1)?|cracks1|cut_gp_indy)\.mesh$/,
  /^(?:grass(?:_ext(?:_flat)?)?\d*|top(?:_far)?\d*|brd_(?:00[2-5]|1)?_kslayer1|bord_rail(?:00[5-8]|_kslayer1)?|ext_bord_new)\.mesh$/,
  /^(?:curb(?:[-_]grass(?:001)?|-detail001|_bumps|s-ext001|s001|s[6-9])|kerb_hi_[2356]|concrete_(?:box00[12]|green001|green_box)|green_new)\.mesh$/,
  /^(?:sand00[1456]|sand_border(?:00[45])?|smesh_68|whiteline01[146]|yellowline00[12])\.mesh$/,
  // Long barriers span cells; keep them continuous while the driving view moves.
  /^(?:barriers_base_(?:[1-9]|1[01])|layout_indy\/barriers_indy(?:_2)?|fence1_[2-59])\.mesh$/,
];
const localBoundaries = /^(?:box-fence00[1-3]|wall-box001|soft_barrier_[12])\.mesh$/;
const indyDistanceBoards: Readonly<Record<string, RegExp>> = {
  "collidables/dist_1.mesh": /^dist_1 [1789]$/i,
  "collidables/dist_2.mesh": /^dist_2 [178]$/i,
  "collidables/dist_3.mesh": /^dist_3 1$/i,
};

export function worldBounds(local: MeshBounds, m: Matrix, bounds: MeshBounds): MeshBounds {
  if (m === identity) return local;
  const [minX, minY, minZ, maxX, maxY, maxZ] = local;
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2, cz = (minZ + maxZ) / 2;
  const ex = (maxX - minX) / 2, ey = (maxY - minY) / 2, ez = (maxZ - minZ) / 2;
  for (let axis = 0; axis < 3; axis++) {
    // Use the same float32 transform the viewer receives.
    const x = Math.fround(m[axis]!), y = Math.fround(m[axis + 4]!), z = Math.fround(m[axis + 8]!);
    const center = x * cx + y * cy + z * cz + Math.fround(m[axis + 12]!);
    const extent = Math.abs(x) * ex + Math.abs(y) * ey + Math.abs(z) * ez;
    bounds[axis] = center - extent;
    bounds[axis + 3] = center + extent;
  }
  return bounds;
}

function emptyBounds(): MeshBounds {
  return [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
}

function includeBounds(bounds: MeshBounds, other: MeshBounds) {
  for (let axis = 0; axis < 3; axis++) {
    bounds[axis] = Math.min(bounds[axis]!, other[axis]!);
    bounds[axis + 3] = Math.max(bounds[axis + 3]!, other[axis + 3]!);
  }
}

export function isCollisionOnly(component: Buffer): boolean {
  for (const [, value] of fields(component, 0, 3)) return value[0] !== 0;
  return false;
}

type Cell = { bounds: MeshBounds; batches: Map<number, Matrix[]> };

export interface IndexedVenue {
  cellSize: number;
  cells: Map<string, Uint8Array<ArrayBuffer>>;
  cellBounds: Record<string, MeshBounds>;
  paths: string[];
  placements: number;
  roadBounds: MeshBounds;
}

// Monza's main road name is misspelled in both the mesh and material.
const roadSurface = /^(?:asph|apshalt|tarmac|track[_ -]?(?:base|surface)|road[_ -]?(?:asph|surface|filler)|race[_ -]?surface|(?:kleine[_ -]?)?kar(?:ou|u)ss?ell)/;
const roadDetail = /(?:crack|runoff|paint|decal|(?:^|_)out|(?:^|_)ext)/;
const roadbed = /^(?:curbs?|kerbs?|concrete|concgrid|green(?:\d|\.|_concrete)|whitelines?|yellowlines?|yellow_bumps|lines_color|drains?)/;
const roadside = /^(?:roads?|grass|gravel|sand|terrain|top(?:[_.]|\d)|runoff|[gs]_border|barriers?|grail|guardrails?|fence|wall|dist[_ -]|brake|trackside|pits?[_ -]|bridge)/;
const opaqueMesh = /^(?:[a-z]?mesh_?\d|object_?\d|sc_\d)/;
const structure = /building|garage|grand[_ -]?stand|gstand|tribun|(?:^|[_-])(?:tower|gantry|podium|scoreboard|hospitality|paddock|race[_-]?control)|^(?:box\d+_lod|box[_-](?:rail|wall|fence)|belt_barrier|bridge|door_back|details_roof)/;
const groundBorder = /^(?:bord_rail|brd_|ext_bord|green_new\.mesh$)/;
// Brands Hatch splits buildings, stands and the paddock ground into unnamed material sections.
const brandsParts = /^(?:bx_|boxes\.|box_int|wall-box|box-fence|build(?:ing)?[2_]|gstand_base|(?:glass_)?direction|soppalco|structures_alpha|tent_alpha|startlights|semaphore)/;
const brandsGround = /^(?:grass_ext_flat|gravel_mask)/;
const brandsNamedParts = /^(?:plane012\.mesh|polymsh_detached5\.mesh|semaph_det_hi)/;

type Selection = { bounds: MeshBounds; road: boolean; roadbed: boolean; structure: boolean };

function selectMesh(read: (path: string) => Buffer, path: string, curated: boolean, complete: boolean): Selection | undefined {
  if (isSharedTreeMesh(path)) {
    const bounds = treeMeshBounds(read(path));
    return bounds && { bounds, road: false, roadbed: false, structure: false };
  }
  const name = path.slice(path.lastIndexOf("/") + 1);
  const roadName = roadSurface.test(name);
  let road = !curated && roadName && !roadDetail.test(name);
  let bed = !curated && roadbed.test(name);
  let ground = !curated && groundBorder.test(name);
  const isRoadside = !curated && (roadName || roadside.test(name));
  const shared = isSharedSceneryMesh(path);
  const brands = path.startsWith(meshRoot);
  let building = structure.test(name) || (brands && brandsNamedParts.test(name));
  const inspectMaterial = opaqueMesh.test(name);
  if (!(complete || road || bed || ground || isRoadside || building || shared || inspectMaterial)) return;

  const data = read(path);
  if (inspectMaterial || (!curated && roadName && !road)) {
    const lod = block(data, 5);
    if (lod) for (const [, section] of fields(lod, 2, 4)) {
      const material = block(section, 4)?.toString().toLowerCase();
      if (!material) continue;
      const file = material.slice(Math.max(material.lastIndexOf("/"), material.lastIndexOf("\\")) + 1);
      if (!curated) {
        if (roadSurface.test(file) && !roadDetail.test(file)) road = true;
        else if (roadbed.test(file)) bed = true;
      }
      if (structure.test(file) || (brands && brandsParts.test(file))) building = true;
      if (brands && brandsGround.test(file)) ground = true;
    }
  }
  if (complete || road || bed || ground || isRoadside || building || shared) {
    return { bounds: meshBounds(data), road, roadbed: bed, structure: building };
  }
}

export function placeInstances(component: Buffer, parent: Matrix, accept: (matrix: Matrix) => void) {
  const packed = block(component, 7);
  if (!packed) return;
  const positions = block(packed, 2), rotations = block(packed, 3), scales = block(packed, 4);
  if (!positions?.length) return;
  if (positions.length % 12 !== 0 || rotations?.length !== positions.length || scales?.length !== positions.length) {
    throw new Error("Invalid EVO instanced mesh transforms");
  }
  for (let i = 0; i < positions.length; i += 12) {
    const local = new Float64Array(16);
    matrix(local,
      positions.readFloatLE(i), positions.readFloatLE(i + 4), positions.readFloatLE(i + 8),
      rotations.readFloatLE(i), rotations.readFloatLE(i + 4), rotations.readFloatLE(i + 8),
      scales.readFloatLE(i), scales.readFloatLE(i + 4), scales.readFloatLE(i + 8));
    accept(compose(parent, local));
  }
}

type CuratedRole = "road" | "base" | "boundary" | "excluded";

function isBrakingBoard(relative: string, object: Buffer): boolean {
  return relative === "collidables/brake_main.mesh" ||
    relative === "collidables/brake_polel.mesh" ||
    indyDistanceBoards[relative]?.test(block(object, 1)?.toString() ?? "") === true;
}

/** How the hand-picked Indy lists treat a mesh; undefined leaves it to `selectMesh`. */
function curatedRole(path: string, object: Buffer): CuratedRole | undefined {
  if (!path.startsWith(meshRoot) && !isSharedSceneryMesh(path)) return "excluded";
  const relative = path.slice(meshRoot.length);
  if (indyRoad.test(relative)) return "road";
  if (isBrakingBoard(relative, object) || baseSurfaces.some(pattern => pattern.test(relative))) return "base";
  if (localBoundaries.test(relative)) return "boundary";
}

function layoutScenes(layout: TrackScene | undefined) {
  const curated = !layout || layout.curatedIndy;
  return {
    curated,
    start: layout?.worldScene ?? worldScene,
    selectedLayout: layout?.layoutScene ?? (curated ? indyScene : undefined),
  };
}

function overlaps([minX, , minZ, maxX, , maxZ]: MeshBounds, area: WorldRect): boolean {
  return minX <= area.maxX && maxX >= area.minX && minZ <= area.maxZ && maxZ >= area.minZ;
}

function walkLayout(read: (path: string) => Buffer, layout: TrackScene | undefined, place: (
  path: string, matrix: Matrix, isBase: boolean, isRoad: boolean, bounds: MeshBounds,
) => void, onLayoutScene?: (scene: Buffer, parent: Matrix) => void, area?: WorldRect) {
  const { curated, start, selectedLayout } = layoutScenes(layout);
  const complete = layout?.complete === true;
  const corridor = drivingCorridor(read, layout ?? indyDriving);
  const selections = new Map<string, Selection | null>();
  const curatedBounds = new Map<string, MeshBounds>();
  const ancestors = new Set<string>();
  const candidate = emptyBounds();
  let foundLayout = false;

  function entersContainer(scene: string, path: string): boolean {
    if (!path.endsWith(".scene") || (layout && !layout.includesContainer(path))) return false;
    return !curated || (scene === start && path === selectedLayout) || indySceneryScene.test(path);
  }

  function isVisibleMesh(kind: number, path: string, component: Buffer): boolean {
    if (!path.endsWith(".mesh") || (layout && !layout.includesMesh(path))) return false;
    return kind === 105 ? complete || isSharedSceneryMesh(path) : !isCollisionOnly(component);
  }

  function placedBounds(path: string, local: MeshBounds, world: Matrix): MeshBounds {
    const bounds = worldBounds(local, world, candidate);
    if (!bounds.every(Number.isFinite)) throw new Error(`Invalid EVO placement bounds: ${path}`);
    return bounds;
  }

  function curatedMeshBounds(path: string): MeshBounds {
    let local = curatedBounds.get(path);
    if (!local) curatedBounds.set(path, local = meshBounds(read(path)));
    return local;
  }

  function meshSelection(path: string): Selection | null {
    let selection = selections.get(path);
    if (selection === undefined) {
      selection = selectMesh(read, path, curated, complete) ?? null;
      selections.set(path, selection);
    }
    return selection;
  }

  function placeSelected(path: string, { bounds: local, road, roadbed, structure: building }: Selection, world: Matrix) {
    // The game ships some grass instances without a finite transform; they have no place to draw.
    if (complete && !world.every(Number.isFinite)) return;
    const bounds = placedBounds(path, local, world);
    const nearRacingLine = (road || roadbed) && corridor.near(bounds, 16, 6);
    if (complete) {
      // Streaming starts from the road, so it stays in every area.
      if (nearRacingLine || !area || overlaps(bounds, area)) place(path, world, nearRacingLine, nearRacingLine && road, bounds);
      return;
    }
    // Building roofs and grandstands are farther from the line than ordinary detail.
    if (nearRacingLine || corridor.near(bounds, building ? 110 : 64, building ? 42 : 24)) {
      place(path, world, nearRacingLine, nearRacingLine && road, bounds);
    }
  }

  /** Places one mesh component. Returns the object's world matrix, still undefined while no component needed it. */
  function placeMesh(kind: number, component: Buffer, path: string, object: Buffer, parent: Matrix, world: Matrix | undefined) {
    const role = curated ? curatedRole(path, object) : undefined;
    if (role === "excluded") return world;
    if (role) {
      const local = curatedMeshBounds(path);
      world ??= compose(parent, transform(block(object, 4)));
      const bounds = placedBounds(path, local, world);
      if (corridor.near(bounds, 64, 24)) place(path, world, role !== "boundary", role === "road", bounds);
      return world;
    }
    const selection = meshSelection(path);
    if (!selection) return world;
    world ??= compose(parent, transform(block(object, 4)));
    if (kind === 105) placeInstances(component, world, matrix => placeSelected(path, selection, matrix));
    else placeSelected(path, selection, world);
    return world;
  }

  function placeObject(scene: string, object: Buffer, parent: Matrix) {
    const components = block(object, 50);
    if (!components) return;
    let world: Matrix | undefined;
    for (const [kind, component] of fields(components, 2, 100, 105, 121)) {
      const reference = block(component, 1);
      if (!reference) continue;
      const path = archiveScenePath(reference.toString());
      if (kind === 121) {
        if (entersContainer(scene, path)) walk(path, world ??= compose(parent, transform(block(object, 4))));
      } else if (isVisibleMesh(kind, path, component)) {
        world = placeMesh(kind, component, path, object, parent, world);
      }
    }
  }

  function walk(scene: string, parent: Matrix) {
    if (ancestors.has(scene)) throw new Error(`Recursive EVO scene container: ${scene}`);
    ancestors.add(scene);
    const isLayout = scene === selectedLayout;
    if (isLayout) {
      if (curated && foundLayout) throw new Error("Duplicate Brands Hatch Indy layout");
      foundLayout = true;
    }
    const data = read(scene);
    if (isLayout) onLayoutScene?.(data, parent);
    for (const [, object] of fields(data, 2, 2)) placeObject(scene, object, parent);
    ancestors.delete(scene);
  }

  walk(start, identity);
  if (curated && !foundLayout) throw new Error("Brands Hatch world is missing its Indy layout");
  // An installed layout may supply its own unmounted metadata container (e.g. Nürburgring BTG).
  if (selectedLayout && !foundLayout) walk(selectedLayout, identity);
}

/** Packs a cell's batches as [mesh, count, ...matrices] little-endian words. */
function encodeCell(cell: Cell): Uint8Array<ArrayBuffer> {
  let words = 0;
  for (const batch of cell.batches.values()) words += 2 + batch.length * 16;
  const bytes = new Uint8Array(words * 4);
  const view = new DataView(bytes.buffer);
  const floats = littleEndian ? new Float32Array(bytes.buffer) : undefined;
  let offset = 0;
  for (const [mesh, batch] of cell.batches) {
    view.setUint32(offset++ * 4, mesh, true);
    view.setUint32(offset++ * 4, batch.length, true);
    for (const matrix of batch) {
      if (floats) floats.set(matrix, offset);
      else for (let i = 0; i < 16; i++) view.setFloat32((offset + i) * 4, matrix[i]!, true);
      offset += 16;
    }
  }
  return bytes;
}

/** Collects mesh placements into the base cell and 64 m detail cells the viewer streams. */
export function createVenueBuilder(cellSize = streamedCellSize) {
  const paths: string[] = [];
  const meshes = new Map<string, number>();
  const base: Cell = { bounds: emptyBounds(), batches: new Map() };
  const cellsById = new Map([["base", base]]);
  const roadBounds = emptyBounds();
  let placements = 0;

  return {
    place(path: string, matrix: Matrix, isBase: boolean, isRoad: boolean, bounds: MeshBounds) {
      let mesh = meshes.get(path);
      if (mesh === undefined) {
        mesh = paths.length;
        paths.push(path);
        meshes.set(path, mesh);
      }
      let cell = base;
      if (isRoad) includeBounds(roadBounds, bounds);
      if (!isBase) {
        const [minX, , minZ, maxX, , maxZ] = bounds;
        const id = `${Math.floor((minX + maxX) / (2 * cellSize))},${Math.floor((minZ + maxZ) / (2 * cellSize))}`;
        let detail = cellsById.get(id);
        if (!detail) cellsById.set(id, detail = { bounds: emptyBounds(), batches: new Map() });
        cell = detail;
        includeBounds(cell.bounds, bounds);
      }
      let batch = cell.batches.get(mesh);
      if (!batch) cell.batches.set(mesh, batch = []);
      batch.push(matrix);
      placements++;
    },
    finish(label: string): IndexedVenue {
      if (!roadBounds.every(Number.isFinite)) throw new Error(`Missing EVO driving surface: ${label}`);

      const cells = new Map<string, Uint8Array<ArrayBuffer>>();
      const cellBounds: Record<string, MeshBounds> = {};
      for (const [id, cell] of cellsById) {
        cells.set(id, encodeCell(cell));
        if (cell !== base) cellBounds[id] = cell.bounds;
      }
      return { cellSize, cells, cellBounds, paths, placements, roadBounds };
    },
  };
}

export function indexVenue(
  read: (path: string) => Buffer,
  descriptor?: TrackScene,
  onLayoutScene?: (scene: Buffer, parent: Matrix) => void,
  /** Part of a complete world to index; without it, all of it. */
  area?: WorldRect,
): IndexedVenue {
  const builder = createVenueBuilder(descriptor?.complete ? completeCellSize : undefined);
  walkLayout(read, descriptor, builder.place, onLayoutScene, area);
  return builder.finish(descriptor?.key ?? "Brands Hatch Indy");
}
