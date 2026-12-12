import type { TimeAttackRoute } from "@raceiq/game-ac-evo-metadata/racing/free-roam/types";
import { createCorridor } from "./driving";
import { buildGroundField, type GroundBounds, type GroundField } from "./ground";
import { isSharedTreeMesh } from "./layouts";
import { meshBounds, treeMeshBounds, type MeshBounds } from "./mesh";
import { compose, identity, transform, type Matrix } from "./scene-transform";
import { archiveScenePath, block, fields } from "./scene-wire";
import { growTerrainTrees } from "./terrain-vegetation";
import { createVenueBuilder, isCollisionOnly, placeInstances, worldBounds, type IndexedVenue } from "./world";

/** Top-level scenes of a free-roam world, in draw order; every other scene is reached through containers. */
function worldScenes(map: string): string[] {
  const root = `content/tracks/${map}/`;
  return [`${root}${map}.scene`, `${root}roads.scene`, `${root}road_signs.scene`];
}

/** Generated road surface meshes; kept in the always-loaded base cell so the road never pops in. */
const generatedRoad = /\/generated\/roadmeshes\/road_mesh_\d+\.mesh$/;

/** Horizontal margin around the route inside which scenery is kept. */
const MARGIN_M = 60;
/** Horizontal margin around the route inside which the terrain's procedural trees are grown. */
const TREE_MARGIN_M = 40;
/** Gameplay-only collision volumes and editor placeholders; they are not scenery and draw as bare walls. */
const notScenery = /^(?:editor\/|content\/tracks\/[^/]+\/objects\/invisible_walls\/)/;
/** Hand-placed grass tufts: up to 150k per route, too small to see from a chase camera. */
const grassTuft = /\/meshes\/vegetation\/low\/grass\//;
/** Sample spacing the route path is densified to, so the margin test never skips a gap in the corridor. */
const SAMPLE_M = 20;

interface Archive {
  read(path: string): Buffer;
  readIndex?(path: string): Buffer;
  readRange(path: string, offset: number, length: number): Buffer;
  exists(path: string): boolean;
}

/**
 * Index only the scenery within {@link MARGIN_M} of a free-roam route. The world has no ideal line and no
 * elevation for its routes, so the corridor follows the route's driving path in the horizontal plane and
 * accepts any height.
 */
export function indexFreeRoamRoutes(archive: Archive, map: string, routes: readonly TimeAttackRoute[]): IndexedVenue & { ground: GroundField } {
  const corridor = createCorridor();
  const area: GroundBounds = { minX: Infinity, minZ: Infinity, maxX: -Infinity, maxZ: -Infinity };
  const roads = new Map<string, Matrix[]>();
  for (const route of routes) {
    const points = route.path.length >= 2 ? route.path : route.gates;
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!;
      corridor.add(a.x, 0, a.z);
      area.minX = Math.min(area.minX, a.x); area.maxX = Math.max(area.maxX, a.x);
      area.minZ = Math.min(area.minZ, a.z); area.maxZ = Math.max(area.maxZ, a.z);
      const b = points[i + 1];
      if (!b) break;
      const steps = Math.floor(Math.hypot(b.x - a.x, b.z - a.z) / SAMPLE_M);
      for (let step = 1; step <= steps; step++) {
        const t = step / (steps + 1);
        corridor.add(a.x + (b.x - a.x) * t, 0, a.z + (b.z - a.z) * t);
      }
    }
  }

  const builder = createVenueBuilder();
  const readIndex = archive.readIndex ?? archive.read;
  const localBounds = new Map<string, MeshBounds | null>();
  const visited = new Set<string>();
  const candidate: MeshBounds = [0, 0, 0, 0, 0, 0];

  function boundsOf(path: string): MeshBounds | null {
    let bounds = localBounds.get(path);
    if (bounds === undefined) {
      const measured = isSharedTreeMesh(path) ? treeMeshBounds(readIndex(path)) : meshBounds(readIndex(path));
      // Empty meshes (placeholders with no vertices) have no extent and nothing to draw.
      bounds = measured?.every(Number.isFinite) ? measured : null;
      localBounds.set(path, bounds);
    }
    return bounds;
  }

  /** Bounds of a mesh component worth placing, or null when it is filtered out or has no extent. */
  function placeableBounds(kind: number, component: Buffer, path: string): MeshBounds | null {
    if (!path.endsWith(".mesh") || notScenery.test(path) || grassTuft.test(path) || (kind === 100 && isCollisionOnly(component)) || !archive.exists(path)) return null;
    return boundsOf(path);
  }

  function placeComponent(kind: number, component: Buffer, path: string, local: MeshBounds, world: Matrix) {
    const isRoad = generatedRoad.test(path);
    const consider = (matrix: Matrix) => {
      const bounds = worldBounds(local, matrix, candidate);
      // The game ships a few degenerate instance transforms; they place nothing visible.
      if (!bounds.every(Number.isFinite)) return;
      if (!corridor.near(bounds, MARGIN_M, Infinity)) return;
      builder.place(path, matrix, isRoad, isRoad, [...bounds]);
      if (!isRoad) return;
      const placed = roads.get(path);
      if (placed) placed.push(new Float64Array(matrix));
      else roads.set(path, [new Float64Array(matrix)]);
    };
    if (kind === 105) placeInstances(component, world, consider);
    else consider(world);
  }

  function walkObject(object: Buffer, components: Buffer, parent: Matrix) {
    let world: Matrix | undefined;
    for (const [kind, component] of fields(components, 2, 100, 105, 121)) {
      const reference = block(component, 1);
      if (!reference) continue;
      const path = archiveScenePath(reference.toString());
      if (kind === 121) {
        if (path.endsWith(".scene")) walk(path, world ??= compose(parent, transform(block(object, 4))));
        continue;
      }
      const local = placeableBounds(kind, component, path);
      if (!local) continue;
      world ??= compose(parent, transform(block(object, 4)));
      placeComponent(kind, component, path, local, world);
    }
  }

  function walk(scene: string, parent: Matrix) {
    if (visited.has(scene) || !archive.exists(scene)) return;
    visited.add(scene);
    for (const [, object] of fields(archive.read(scene), 2, 2)) {
      const components = block(object, 50);
      if (components) walkObject(object, components, parent);
    }
  }

  for (const scene of worldScenes(map)) walk(scene, identity);

  const blockBounds: MeshBounds = [0, 0, 0, 0, 0, 0];
  growTerrainTrees(
    archive,
    map,
    { minX: area.minX - TREE_MARGIN_M, minZ: area.minZ - TREE_MARGIN_M, maxX: area.maxX + TREE_MARGIN_M, maxZ: area.maxZ + TREE_MARGIN_M },
    (minX, minZ, maxX, maxZ) => {
      blockBounds[0] = minX; blockBounds[2] = minZ; blockBounds[3] = maxX; blockBounds[5] = maxZ;
      return corridor.near(blockBounds, TREE_MARGIN_M, Infinity);
    },
    (path, matrix) => {
      // Keep only trees whose trunk stands within the margin; blocks are coarser than the margin.
      blockBounds[0] = blockBounds[3] = matrix[12]!;
      blockBounds[2] = blockBounds[5] = matrix[14]!;
      if (!corridor.near(blockBounds, TREE_MARGIN_M, Infinity)) return;
      const local = boundsOf(path);
      if (!local) return;
      builder.place(path, matrix, false, false, [...worldBounds(local, matrix, candidate)]);
    },
  );
  const venue = builder.finish(`${map}/${routes.map(route => route.id).join("+")}`);
  const ground = buildGroundField(map, area, roads, archive);
  return { ...venue, ground };
}
