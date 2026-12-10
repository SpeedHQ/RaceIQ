import { isSharedTreeMesh } from "./evo-scene/layouts";
import { decodeMesh } from "./evo-scene/mesh";
import { decodeMaterial } from "./evo-scene/texture";
import type { IndexedVenue } from "./evo-scene/world";
import { evoArchivePath, type EvoSceneArchive } from "./evo-scene-install";

export const evoSceneHeaders = {
  "Cache-Control": "no-store",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
};

const packetHeaders = { ...evoSceneHeaders, "Content-Type": "application/octet-stream" };

export function evoSceneError(status: 400 | 404 | 422 | 503, error: string): Response {
  return Response.json({ error }, { status, headers: evoSceneHeaders });
}

type Span = readonly [number, number];

export interface EvoSceneResources {
  directory: Pick<IndexedVenue, "cellSize" | "cellBounds" | "placements" | "roadBounds"> & { cells: string[]; meshCount: number };
  resource(kind: string, id: string): Response;
}

const cellId = /^(?:base|-?(?:0|[1-9]\d*),-?(?:0|[1-9]\d*))$/;
const assetId = /^(?:0|[1-9]\d*)$/;
// Kerb and rumble-strip meshes or materials, matched on the archive file name only.
export const kerbSurface = /(?:^|\/)(?:[^/]*[_\-. ])?(?:curbs?|kerbs?|rumbles?)(?:[_\-. \d][^/]*)?$/i;

// Asset-local offsets let the browser discard one resource without retaining unrelated buffers.
export function packet(build: (append: (array: Float32Array | Uint32Array | Uint16Array | Uint8Array) => Span) => unknown): Blob {
  const parts: BlobPart[] = [];
  let size = 0;
  const meta = build(array => {
    const padding = (4 - size % 4) % 4;
    if (padding) { parts.push(new Uint8Array(padding)); size += padding; }
    const offset = size;
    parts.push(new Uint8Array(array.buffer as ArrayBuffer, array.byteOffset, array.byteLength));
    size += array.byteLength;
    return [offset, array.length];
  });
  const header = new TextEncoder().encode(JSON.stringify(meta));
  const prefix = new Uint8Array(4 + Math.ceil(header.length / 4) * 4);
  new DataView(prefix.buffer).setUint32(0, header.length, true);
  prefix.set(header, 4);
  return new Blob([prefix, ...parts], { type: "application/octet-stream" });
}

export function createEvoSceneResources(
  venue: IndexedVenue,
  { read, exists }: Pick<EvoSceneArchive, "read" | "exists">,
): EvoSceneResources {
  const materialIds = new Map<string, number>();
  const materials: string[] = [];

  function meshPacket(path: string) {
    const tree = isSharedTreeMesh(path) || undefined;
    const mesh = decodeMesh(read(path), tree);
    const kerbMesh = kerbSurface.test(path);
    return packet(append => ({
      path, positions: append(mesh.positions), normals: mesh.normals ? append(mesh.normals) : null,
      uvs: append(mesh.uvs), indices: append(mesh.indices),
      uvChannels: mesh.uvChannels.slice(1).map(uv => uv ? append(uv) : null),
      groups: mesh.groups.map(({ start, count, material }) => {
        const key = evoArchivePath(material).toLowerCase();
        let id = materialIds.get(key);
        if (id === undefined) { id = materials.length; materials.push(material); materialIds.set(key, id); }
        const kerb = kerbMesh || kerbSurface.test(key) || undefined;
        // Trees show only in the textured style.
        return { start, count, material: id, materialPath: material, kerb, tree };
      }),
    }));
  }

  function materialPacket(path: string) {
    const { surface, ...state } = decodeMaterial(read, path, exists);
    return packet(append => {
      const pack = (map: NonNullable<typeof surface>["color"]) => {
        if (!map) return;
        const { rgba, ...description } = map;
        return { ...description, bytes: append(rgba) };
      };
      return { ...state, tint: surface?.tint, color: pack(surface?.color), opacity: pack(surface?.opacity) };
    });
  }

  return {
    directory: {
      cellSize: venue.cellSize, cells: [...venue.cells.keys()], meshCount: venue.paths.length,
      cellBounds: venue.cellBounds,
      placements: venue.placements, roadBounds: venue.roadBounds,
    },
    resource(kind: string, id: string): Response {
      const index = kind === "cell" ? undefined : Number(id);
      const valid = id === id.trim() && (index === undefined ? cellId.test(id) :
        (kind === "mesh" || kind === "material") && assetId.test(id) && Number.isSafeInteger(index));
      if (!valid) return evoSceneError(400, "Invalid EVO scene resource");
      try {
        let body: Uint8Array<ArrayBuffer> | Blob | undefined;
        if (index === undefined) {
          body = venue.cells.get(id);
        } else {
          const path = (kind === "mesh" ? venue.paths : materials)[index];
          if (path) body = kind === "mesh" ? meshPacket(path) : materialPacket(path);
        }
        return body
          ? new Response(body, { headers: packetHeaders })
          : evoSceneError(404, "EVO scene resource not found");
      } catch {
        return evoSceneError(422, "Cannot decode EVO scene resource");
      }
    },
  };
}
