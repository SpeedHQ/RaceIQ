import { isSharedTreeMesh } from "./evo-scene/layouts";
import { decodeMesh } from "./evo-scene/mesh";
import { decodeMaterial } from "./evo-scene/texture";
import type { IndexedVenue } from "./evo-scene/world";
import { groundTilePng } from "./evo-scene/ground-tile";
import { satellitePng, type WorldRect } from "./evo-scene/satellite";
import { evoCarGlb } from "./evo-scene/car-glb";
import { evoArchivePath, openEvoSceneArchive, type EvoSceneArchive } from "./evo-scene-install";
import type { SceneDecoder } from "./scene-engine/scene-decoder";
import { packetBlob, packetContent, packetHeaders, sceneError, type PacketContent, type SceneResources } from "./scene-engine/packet";

const cellId = /^(?:base|-?(?:0|[1-9]\d*),-?(?:0|[1-9]\d*))$/;
const assetId = /^(?:0|[1-9]\d*)$/;
// Kerb and rumble-strip meshes or materials, matched on the archive file name only.
export const kerbSurface = /(?:^|\/)(?:[^/]*[_\-. ])?(?:curbs?|kerbs?|rumbles?)(?:[_\-. \d][^/]*)?$/i;

type EvoSceneAssetKind = "mesh" | "material";
type MeshMeta = { groups: { start: number; count: number; material?: number; materialPath: string }[] };

/** Decodes one mesh or material by archive path. A mesh names its materials by path; the caller assigns their IDs. */
export type EvoSceneDecoder = (kind: EvoSceneAssetKind, path: string) => PacketContent | Promise<PacketContent>;

function decodeEvoSceneAsset({ read, exists }: Pick<EvoSceneArchive, "read" | "exists">, kind: EvoSceneAssetKind, path: string, colorSize?: number): PacketContent {
  if (kind === "mesh") {
    const tree = isSharedTreeMesh(path) || undefined;
    const mesh = decodeMesh(read(path), tree);
    const kerbMesh = kerbSurface.test(path);
    return packetContent((append): MeshMeta & Record<string, unknown> => ({
      path, positions: append(mesh.positions), normals: mesh.normals ? append(mesh.normals) : null,
      uvs: append(mesh.uvs), indices: append(mesh.indices),
      uvChannels: mesh.uvChannels.slice(1).map(uv => uv ? append(uv) : null),
      groups: mesh.groups.map(({ start, count, material }) => {
        const kerb = kerbMesh || kerbSurface.test(evoArchivePath(material).toLowerCase()) || undefined;
        // Trees show only in the textured style.
        return { start, count, materialPath: material, kerb, tree };
      }),
    }));
  }
  const { surface, ...state } = decodeMaterial(read, path, exists, undefined, colorSize === undefined ? undefined : { color: colorSize, mask: 512 });
  return packetContent(append => {
    const pack = (map: NonNullable<typeof surface>["color"]) => {
      if (!map) return;
      const { rgba, ...description } = map;
      return { ...description, bytes: append(rgba) };
    };
    return { ...state, tint: surface?.tint, color: pack(surface?.color), opacity: pack(surface?.opacity) };
  });
}

/** Decodes on the calling thread. */
export function archiveDecoder(archive: Pick<EvoSceneArchive, "read" | "exists">): EvoSceneDecoder {
  return (kind, path) => decodeEvoSceneAsset(archive, kind, path);
}

// A pool worker keeps the archive it last decoded from open between jobs.
let open: { path: string; archive: EvoSceneArchive } | undefined;

function closeArchive() {
  try { open?.archive.close(); } catch { /* A retired archive must not stay open. */ }
  open = undefined;
}

function workerArchive(path: string): EvoSceneArchive {
  if (open?.path !== path) {
    closeArchive();
    open = { path, archive: openEvoSceneArchive(path) };
  }
  return open.archive;
}

export const evoAssetDecoder: SceneDecoder<{ archive: string; kind: EvoSceneAssetKind; path: string; colorSize?: number }, { meta: unknown; body: ArrayBuffer }> = {
  async decode({ archive, kind, path, colorSize }) {
    const { meta, parts } = decodeEvoSceneAsset(workerArchive(archive), kind, path, colorSize);
    return { meta, body: await new Blob(parts).arrayBuffer() };
  },
  transfer: ({ body }) => [body],
  retire: closeArchive,
};

/** A PNG that left a decoder; `null` when the source has no such image. */
type PngResult = { png: ArrayBuffer | null };

function pngResult(png: Buffer | null): PngResult {
  return { png: png && png.buffer.slice(png.byteOffset, png.byteOffset + png.byteLength) as ArrayBuffer };
}

const transferPng = ({ png }: PngResult) => png ? [png] : [];

/** One aerial-photo ground tile, cropped of its overlap border; decoding and PNG deflate are CPU-heavy. */
export const evoGroundTileDecoder: SceneDecoder<{ archive: string; map: string; x: number; z: number }, PngResult> = {
  decode: ({ archive, map, x, z }) => pngResult(groundTilePng(workerArchive(archive), map, x, z)),
  transfer: transferPng,
  retire: closeArchive,
};

/** The aerial photo of a free-roam map over a world rectangle. */
export const evoSatelliteDecoder: SceneDecoder<{ archive: string; map: string; rect: WorldRect }, PngResult> = {
  decode: ({ archive, map, rect }) => pngResult(satellitePng(workerArchive(archive), map, rect)),
  transfer: transferPng,
  retire: closeArchive,
};

/** An installed car as a binary glTF; `null` when the archive has no body for the model. */
export const evoCarDecoder: SceneDecoder<{ archive: string; model: string; full: boolean }, { glb: ArrayBuffer | null }> = {
  decode({ archive, model, full }) {
    const glb = evoCarGlb(workerArchive(archive), model, full);
    if (!glb) return { glb: null };
    const { buffer, byteOffset, byteLength } = glb;
    return { glb: byteLength === buffer.byteLength ? buffer : buffer.slice(byteOffset, byteOffset + byteLength) };
  },
  transfer: ({ glb }) => glb ? [glb] : [],
  retire: closeArchive,
};

export function createEvoSceneResources(venue: IndexedVenue, decode: EvoSceneDecoder): SceneResources {
  const materialIds = new Map<string, number>();
  const materials: string[] = [];

  function validResource(kind: string, id: string, index: number | undefined): boolean {
    if (id !== id.trim()) return false;
    if (index === undefined) return cellId.test(id);
    return (kind === "mesh" || kind === "material") && assetId.test(id) && Number.isSafeInteger(index);
  }

  /** Numbers each mesh group's material by archive path, registering materials in first-seen order. */
  function assignMaterials(meta: MeshMeta): void {
    for (const group of meta.groups) {
      const key = evoArchivePath(group.materialPath).toLowerCase();
      let material = materialIds.get(key);
      if (material === undefined) { material = materials.length; materials.push(group.materialPath); materialIds.set(key, material); }
      group.material = material;
    }
  }

  async function assetBody(kind: EvoSceneAssetKind, index: number): Promise<Blob | undefined> {
    const path = (kind === "mesh" ? venue.paths : materials)[index];
    if (!path) return undefined;
    const content = await decode(kind, path);
    if (kind === "mesh") assignMaterials(content.meta as MeshMeta);
    return packetBlob(content);
  }

  return {
    directory: {
      cellSize: venue.cellSize, cells: [...venue.cells.keys()], meshCount: venue.paths.length,
      cellBounds: venue.cellBounds,
      placements: venue.placements, roadBounds: venue.roadBounds,
    },
    async resource(kind: string, id: string): Promise<Response> {
      const index = kind === "cell" ? undefined : Number(id);
      if (!validResource(kind, id, index)) return sceneError(400, "Invalid EVO scene resource");
      try {
        const body = index === undefined ? venue.cells.get(id) : await assetBody(kind as EvoSceneAssetKind, index);
        return body
          ? new Response(body, { headers: packetHeaders })
          : sceneError(404, "EVO scene resource not found");
      } catch {
        return sceneError(422, "Cannot decode EVO scene resource");
      }
    },
  };
}
