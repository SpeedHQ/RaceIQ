import { isSharedTreeMesh } from "./evo-scene/layouts";
import { decodeMesh } from "./evo-scene/mesh";
import { decodeMaterial } from "./evo-scene/texture";
import type { IndexedVenue } from "./evo-scene/world";
import { evoArchivePath, openEvoSceneArchive, type EvoSceneArchive } from "./evo-scene-install";
import { decodeOnPool } from "./scene-engine/decode-pool";
import type { SceneDecoder } from "./scene-engine/decoders";
import { packetBlob, packetContent, packetHeaders, sceneError, type PacketContent, type SceneResources } from "./scene-engine/packet";

const cellId = /^(?:base|-?(?:0|[1-9]\d*),-?(?:0|[1-9]\d*))$/;
const assetId = /^(?:0|[1-9]\d*)$/;
// Kerb and rumble-strip meshes or materials, matched on the archive file name only.
export const kerbSurface = /(?:^|\/)(?:[^/]*[_\-. ])?(?:curbs?|kerbs?|rumbles?)(?:[_\-. \d][^/]*)?$/i;

export type EvoSceneAssetKind = "mesh" | "material";
type MeshMeta = { groups: { start: number; count: number; material?: number; materialPath: string }[] };

/** Decodes one mesh or material by archive path. A mesh names its materials by path; the caller assigns their IDs. */
export type EvoSceneDecoder = (kind: EvoSceneAssetKind, path: string) => PacketContent | Promise<PacketContent>;

export function decodeEvoSceneAsset({ read, exists }: Pick<EvoSceneArchive, "read" | "exists">, kind: EvoSceneAssetKind, path: string): PacketContent {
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
  const { surface, ...state } = decodeMaterial(read, path, exists);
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

export const evoAssetDecoder: SceneDecoder<{ archive: string; kind: EvoSceneAssetKind; path: string }, { meta: unknown; body: ArrayBuffer }> = {
  async decode({ archive, kind, path }) {
    if (open?.path !== archive) {
      closeArchive();
      open = { path: archive, archive: openEvoSceneArchive(archive) };
    }
    const { meta, parts } = decodeEvoSceneAsset(open.archive, kind, path);
    return { meta, body: await new Blob(parts).arrayBuffer() };
  },
  transfer: ({ body }) => [body],
  retire: closeArchive,
};

/** Decodes assets of the archive at `archive` on the decode worker pool. */
export function workerDecoder(archive: string): EvoSceneDecoder {
  return async (kind, path) => {
    const { meta, body } = await decodeOnPool("evo-asset", { archive, kind, path });
    return { meta, parts: [body] };
  };
}

export function createEvoSceneResources(venue: IndexedVenue, decode: EvoSceneDecoder): SceneResources {
  const materialIds = new Map<string, number>();
  const materials: string[] = [];

  return {
    directory: {
      cellSize: venue.cellSize, cells: [...venue.cells.keys()], meshCount: venue.paths.length,
      cellBounds: venue.cellBounds,
      placements: venue.placements, roadBounds: venue.roadBounds,
    },
    async resource(kind: string, id: string): Promise<Response> {
      const index = kind === "cell" ? undefined : Number(id);
      const valid = id === id.trim() && (index === undefined ? cellId.test(id) :
        (kind === "mesh" || kind === "material") && assetId.test(id) && Number.isSafeInteger(index));
      if (!valid) return sceneError(400, "Invalid EVO scene resource");
      try {
        let body: Uint8Array<ArrayBuffer> | Blob | undefined;
        if (index === undefined) {
          body = venue.cells.get(id);
        } else {
          const path = (kind === "mesh" ? venue.paths : materials)[index];
          if (path) {
            const content = await decode(kind as EvoSceneAssetKind, path);
            if (kind === "mesh") {
              for (const group of (content.meta as MeshMeta).groups) {
                const key = evoArchivePath(group.materialPath).toLowerCase();
                let material = materialIds.get(key);
                if (material === undefined) { material = materials.length; materials.push(group.materialPath); materialIds.set(key, material); }
                group.material = material;
              }
            }
            body = packetBlob(content);
          }
        }
        return body
          ? new Response(body, { headers: packetHeaders })
          : sceneError(404, "EVO scene resource not found");
      } catch {
        return sceneError(422, "Cannot decode EVO scene resource");
      }
    },
  };
}
