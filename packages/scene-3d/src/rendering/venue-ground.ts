import { float, max, positionLocal, smoothstep, texture, uniform, vec2 } from "three/tsl";
import * as THREE from "three/webgpu";

/**
 * Mirrors the server's ground directory: a height grid and the aerial-photo tiles covering it. The grid's
 * heights (row-major, z outer, little-endian float32) are fetched from `<resourceBase>/ground/heights`.
 */
export type VenueGround = {
  step: number;
  x0: number;
  z0: number;
  cols: number;
  rows: number;
  tiles: [number, number][];
};

type GroundRequest = (path: string, init: RequestInit) => Promise<Response>;

/** One photo tile: its mesh once the image arrived, and what it owns on the GPU. */
interface GroundTile {
  tx: number;
  tz: number;
  evicted: boolean;
  abort: AbortController;
  mesh?: THREE.Mesh;
  resources: { dispose(): void }[];
}

interface GroundStream {
  /** Show only ground within `radius` metres of venue-space (x, z); `Infinity` shows the whole world. */
  focus(x: number, z: number, radius: number): void;
  dispose(): void;
}

/** Side of one photo tile, metres; matches the server. */
const TILE_M = 2048;
/** Ground this close to the track stays visible past the focus radius, so distant track sits on terrain. */
const CORRIDOR_M = 100;
/** The corridor's outer metres fade out instead of ending in a hard line. */
const CORRIDOR_FADE_M = 40;
/** The streamed ground's outer metres fade out instead of ending in a hard circle. */
const FOCUS_FADE_M = 120;
/** Corridor mask resolution, metres per texel, coarsened so the mask stays within this many texels a side. */
const CORRIDOR_TEXEL_M = 4;
const CORRIDOR_MAX_TEXELS = 4096;

export type GroundPolyline = readonly { x: number; z: number }[];

const tileKey = (tx: number, tz: number) => (tx + 32768) * 65536 + tz + 32768;

/** Rasterize every polyline, widened by the corridor distance, over the ground grid; undefined when nothing lands. */
function corridorMask(ground: VenueGround, lines: readonly GroundPolyline[]) {
  const { x0, z0 } = ground;
  const width = (ground.cols - 1) * ground.step, depth = (ground.rows - 1) * ground.step;
  const texel = Math.max(CORRIDOR_TEXEL_M, width / CORRIDOR_MAX_TEXELS, depth / CORRIDOR_MAX_TEXELS);
  const cols = Math.ceil(width / texel) + 1, rows = Math.ceil(depth / texel) + 1;
  const cells = new Uint8Array(cols * rows);
  const reach = CORRIDOR_M / texel, solid = (CORRIDOR_M - CORRIDOR_FADE_M) / texel, span = Math.ceil(reach);
  const tiles = new Set<number>();
  // The disc stamped at every sample, computed once: cell offsets and the mask value each takes.
  const disc: { dx: number; dz: number; value: number }[] = [];
  for (let dz = -span; dz <= span; dz++) {
    for (let dx = -span; dx <= span; dx++) {
      const offset = Math.hypot(dx, dz);
      if (offset >= reach) continue;
      const value = offset <= solid ? 255 : Math.round(255 * (reach - offset) / (reach - solid));
      if (value > 0) disc.push({ dx, dz, value });
    }
  }
  const stamp = (x: number, z: number) => {
    const cx = Math.round((x - x0) / texel), cz = Math.round((z - z0) / texel);
    for (const { dx, dz, value } of disc) {
      const col = cx + dx, row = cz + dz;
      if (col < 0 || col >= cols || row < 0 || row >= rows) continue;
      const cell = row * cols + col;
      if (value <= cells[cell]!) continue;
      if (!cells[cell]) tiles.add(tileKey(Math.floor((x0 + col * texel) / TILE_M), Math.floor((z0 + row * texel) / TILE_M)));
      cells[cell] = value;
    }
  };
  // Samples closer together than half a texel add nothing: stamp only once the line has moved that far.
  const minGap = texel / 2;
  for (const line of lines) {
    let lastX = NaN, lastZ = NaN;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1]!, b = line[i]!;
      if (![a.x, a.z, b.x, b.z].every(Number.isFinite)) continue;
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / minGap));
      for (let k = 0; k <= steps; k++) {
        const x = a.x + (b.x - a.x) * k / steps, z = a.z + (b.z - a.z) * k / steps;
        if (Math.hypot(x - lastX, z - lastZ) < minGap) continue;
        stamp(x, z);
        lastX = x;
        lastZ = z;
      }
    }
  }
  if (!tiles.size) return undefined;
  const map = new THREE.DataTexture(cells, cols, rows, THREE.RedFormat, THREE.UnsignedByteType);
  map.magFilter = map.minFilter = THREE.LinearFilter;
  map.generateMipmaps = false;
  map.needsUpdate = true;
  return { map, cols, rows, texel, tiles };
}

export function validVenueGround(ground: unknown): ground is VenueGround {
  const g = ground as VenueGround | undefined;
  return !!g && typeof g === "object"
    && [g.step, g.x0, g.z0].every(Number.isFinite) && g.step > 0 && TILE_M % g.step === 0
    && Number.isSafeInteger(g.cols) && Number.isSafeInteger(g.rows) && g.cols >= 2 && g.rows >= 2
    && Array.isArray(g.tiles) && g.tiles.every(tile => Array.isArray(tile) && tile.length === 2 && tile.every(Number.isSafeInteger));
}

function tileGeometry(ground: VenueGround, heights: Float32Array, tx: number, tz: number): THREE.BufferGeometry | undefined {
  const { step, x0, z0, cols, rows } = ground;
  const first = (origin: number, count: number, tile: number) => {
    const lo = Math.max(0, Math.ceil((tile * TILE_M - origin) / step));
    const hi = Math.min(count - 1, Math.floor(((tile + 1) * TILE_M - origin) / step));
    return [lo, hi] as const;
  };
  const [c0, c1] = first(x0, cols, tx);
  const [r0, r1] = first(z0, rows, tz);
  if (c1 <= c0 || r1 <= r0) return;
  const width = c1 - c0 + 1, depth = r1 - r0 + 1;
  const positions = new Float32Array(width * depth * 3);
  const uvs = new Float32Array(width * depth * 2);
  for (let r = 0; r < depth; r++) {
    for (let c = 0; c < width; c++) {
      const vertex = r * width + c;
      const x = x0 + (c0 + c) * step, z = z0 + (r0 + r) * step;
      positions[vertex * 3] = x;
      positions[vertex * 3 + 1] = heights[(r0 + r) * cols + c0 + c]!;
      positions[vertex * 3 + 2] = z;
      uvs[vertex * 2] = (x - tx * TILE_M) / TILE_M;
      uvs[vertex * 2 + 1] = (z - tz * TILE_M) / TILE_M;
    }
  }
  const indices = new Uint32Array((width - 1) * (depth - 1) * 6);
  let at = 0;
  for (let r = 0; r < depth - 1; r++) {
    for (let c = 0; c < width - 1; c++) {
      const a = r * width + c, b = a + width, d = a + 1, e = b + 1;
      indices.set([a, b, d, d, b, e], at);
      at += 6;
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

/**
 * Add the aerial-photo ground of a free-roam world under `root`: fetch its heights, then one textured mesh
 * per photo tile within the focus radius or under the track corridor as each image arrives. Ground past the
 * radius is cut off, except within the corridor of `trackLines`, so the photo terrain ends with the streamed
 * scenery instead of running to the horizon while the distant track still sits on terrain. With `wireframeFill`
 * the terrain matches wireframe scenery instead: no photos, a flat fill of that (live) colour. Cosmetic: a
 * failure leaves the ground bare and is reported to the console.
 */
export function streamGround(
  root: THREE.Object3D,
  ground: VenueGround,
  { resourceBase, request, invalidate, trackLines = [], wireframeFill }: {
    resourceBase: string;
    request: GroundRequest;
    invalidate: () => void;
    trackLines?: readonly GroundPolyline[];
    wireframeFill?: THREE.Color;
  },
): GroundStream {
  const group = new THREE.Group();
  group.name = "venue-ground";
  root.add(group);
  const controller = new AbortController();
  const { signal } = controller;
  const resources: { dispose(): void }[] = [];
  // Ground meshes sit at the venue root's identity, so local position is venue space.
  const center = uniform(new THREE.Vector2());
  // A finite stand-in for "no cutoff": GPU uniforms do not reliably carry Infinity.
  const unlimited = 1e9;
  const cutoff = uniform(unlimited);
  const focusFade = float(1).sub(smoothstep(cutoff.sub(FOCUS_FADE_M), cutoff, positionLocal.xz.sub(center).length()));
  const corridor = corridorMask(ground, trackLines);
  if (corridor) resources.push(corridor.map);
  const fade = corridor
    ? max(focusFade, texture(corridor.map, positionLocal.xz.sub(vec2(ground.x0, ground.z0)).div(corridor.texel).add(0.5).div(vec2(corridor.cols, corridor.rows))).r)
    : focusFade;
  const maskNode = fade.greaterThan(0.004);
  // Opaque like wireframe scenery fills, so hills hide what is behind them; pushed back so scenery edges on it still draw.
  const fillMaterial = wireframeFill && new THREE.MeshBasicNodeMaterial({ polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  if (fillMaterial) {
    fillMaterial.colorNode = uniform(wireframeFill);
    fillMaterial.maskNode = maskNode;
    resources.push(fillMaterial);
  }
  const requested = new Map<string, GroundTile>();
  let heights: Float32Array | undefined;
  let focusX = 0, focusZ = 0, focusRadius = Infinity, focused = false;
  // Tiles are kilometres wide: coverage is only re-checked once the focus moves this far.
  const recheckDistance = 64;

  async function fetchOk(path: string) {
    const response = await request(path, { signal, mode: "same-origin" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  }

  async function loadTile(heights: Float32Array, key: string, tx: number, tz: number) {
    const tile: GroundTile = { tx, tz, evicted: false, abort: new AbortController(), resources: [] };
    requested.set(key, tile);
    const geometry = tileGeometry(ground, heights, tx, tz);
    if (!geometry) return;
    tile.resources.push(geometry);
    if (fillMaterial) {
      tile.mesh = new THREE.Mesh(geometry, fillMaterial);
      group.add(tile.mesh);
      invalidate();
      return;
    }
    try {
      const tileSignal = AbortSignal.any([signal, tile.abort.signal]);
      const response = await request(`${resourceBase}/ground/${tx}_${tz}`, { signal: tileSignal, mode: "same-origin" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const image = await createImageBitmap(await response.blob());
      if (tileSignal.aborted) { image.close(); return; }
      const map = new THREE.Texture(image);
      // Image row 0 is the tile's minimum z, matching the geometry's v; WebGPU would otherwise flip it.
      map.flipY = false;
      map.colorSpace = THREE.SRGBColorSpace;
      map.anisotropy = 8;
      map.needsUpdate = true;
      // Front side only: a camera dipping into a hillside sees through it instead of the terrain's underside.
      // Transparent so the edges fade into the background; drawn first among transparents so foliage stays on top.
      const material = new THREE.MeshBasicNodeMaterial({ map, transparent: true });
      material.opacityNode = fade;
      material.maskNode = maskNode;
      tile.resources.push(map, material);
      const mesh = new THREE.Mesh(geometry, material);
      mesh.renderOrder = -1;
      tile.mesh = mesh;
      group.add(mesh);
      invalidate();
    } catch (error) {
      if (!signal.aborted && !tile.evicted) console.warn(`[RaceIQ scene] ground tile ${tx},${tz} failed`, error);
    }
  }

  /** Release a tile's mesh, geometry, texture and material; a later focus may request it again. */
  function evictTile(key: string, tile: GroundTile) {
    tile.evicted = true;
    tile.abort.abort();
    tile.mesh?.removeFromParent();
    for (const resource of tile.resources) resource.dispose();
    requested.delete(key);
    invalidate();
  }

  /**
   * Release every loaded tile past the focus circle (padded by twice the re-check distance, so a tile at the edge
   * does not reload on each re-check) that is not under the corridor, then start every not-yet-requested tile
   * touching the circle (padded by the re-check distance), then the corridor's.
   */
  function loadFocusedTiles() {
    if (!heights || !focused) return;
    const reach = focusRadius + recheckDistance;
    const distance = (tx: number, tz: number) => Math.hypot(
      Math.max(0, tx * TILE_M - focusX, focusX - (tx + 1) * TILE_M),
      Math.max(0, tz * TILE_M - focusZ, focusZ - (tz + 1) * TILE_M),
    );
    for (const [key, tile] of requested) {
      if (distance(tile.tx, tile.tz) > reach + recheckDistance && !corridor?.tiles.has(tileKey(tile.tx, tile.tz))) evictTile(key, tile);
    }
    for (const [tx, tz] of ground.tiles) {
      const key = `${tx},${tz}`;
      if (requested.has(key) || distance(tx, tz) > reach) continue;
      void loadTile(heights, key, tx, tz);
    }
    if (!corridor) return;
    for (const [tx, tz] of ground.tiles) {
      const key = `${tx},${tz}`;
      if (requested.has(key) || !corridor.tiles.has(tileKey(tx, tz))) continue;
      void loadTile(heights, key, tx, tz);
    }
  }

  void (async () => {
    try {
      const loaded = new Float32Array(await (await fetchOk(`${resourceBase}/ground/heights`)).arrayBuffer());
      if (loaded.length !== ground.cols * ground.rows || !loaded.every(Number.isFinite)) throw new Error("Invalid ground heights");
      if (signal.aborted) return;
      heights = loaded;
      loadFocusedTiles();
    } catch (error) {
      if (!signal.aborted) console.warn("[RaceIQ scene] ground heights failed", error);
    }
  })();

  return {
    focus(x, z, radius) {
      if (signal.aborted || !Number.isFinite(x) || !Number.isFinite(z)) return;
      center.value.set(x, z);
      cutoff.value = Number.isFinite(radius) ? radius : unlimited;
      if (focused && radius === focusRadius && Math.abs(x - focusX) < recheckDistance && Math.abs(z - focusZ) < recheckDistance) return;
      focused = true;
      focusX = x;
      focusZ = z;
      focusRadius = radius;
      loadFocusedTiles();
    },
    dispose() {
      controller.abort();
      group.removeFromParent();
      for (const resource of resources) resource.dispose();
      for (const tile of requested.values()) for (const resource of tile.resources) resource.dispose();
    },
  };
}
