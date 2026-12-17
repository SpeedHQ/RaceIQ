import type { FmMaterialResource, FmVenueIndex } from "./fm-scene/venue";
import { decodeSceneOnPool } from "./scene-engine/scene-decode-pool";
import { packet, packetHeaders as headers, sceneError, type SceneResources } from "./scene-engine/packet";

const TEXTURED_MATERIAL_CACHE_SIZE = 192;
const CUTOUT_ALPHA_TEST = 0.5;
const texturedMaterials = new Map<string, Promise<Blob>>();

function flatMaterial({ tint, transparent }: Exclude<FmMaterialResource, Blob>): Blob {
  return packet(() => ({ doubleSide: true, ...(transparent ? { transparent: true } : {}), tint }));
}

function texturedMaterial(index: FmVenueIndex, material: Exclude<FmMaterialResource, Blob>): Promise<Blob> {
  const { texture, tint, transparent } = material;
  const key = `${index.dedupe ?? ""}|${index.textureArchives.join("|")}|${texture.hash}|${texture.cap}|${texture.repeat.join(",")}|${texture.cutout ? 1 : 0}|${tint.join(",")}|${transparent ? 1 : 0}`;
  const cached = texturedMaterials.get(key);
  if (cached) return cached;
  const pending = decodeSceneOnPool("fm-texture", {
    paths: index.textureArchives,
    dedupe: index.dedupe,
    hash: texture.hash,
    cap: texture.cap,
    cutout: texture.cutout,
  }).then(decoded => {
    if ("missing" in decoded) return flatMaterial(material);
    return packet(append => ({
      doubleSide: true,
      ...(transparent ? { transparent: true } : {}),
      tint: [1, 1, 1, tint[3]],
      color: { width: decoded.width, height: decoded.height, repeat: texture.repeat, bytes: append(decoded.rgba) },
      ...(decoded.opacity
        ? { alphaTest: CUTOUT_ALPHA_TEST, opacity: { width: decoded.width, height: decoded.height, repeat: texture.repeat, bytes: append(decoded.opacity) } }
        : {}),
    }));
  });
  texturedMaterials.set(key, pending);
  pending.catch(() => texturedMaterials.delete(key));
  if (texturedMaterials.size > TEXTURED_MATERIAL_CACHE_SIZE) {
    const oldest = texturedMaterials.keys().next().value;
    if (oldest !== undefined) texturedMaterials.delete(oldest);
  }
  return pending;
}
type MeshEntry = FmVenueIndex["meshes"][number];
type SingleMesh = Exclude<MeshEntry, { parts: unknown }>;
type BaseTileMesh = Extract<MeshEntry, { parts: unknown }>;

const INVALID_RESOURCE = "Invalid Forza Motorsport scene resource";
const MISSING_RESOURCE = "Forza Motorsport scene resource not found";

function cellResponse(index: FmVenueIndex, id: string): Response {
  if (id !== "base" && !/^-?\d+,-?\d+$/.test(id)) return sceneError(400, INVALID_RESOURCE);
  const cell = index.cells.get(id);
  if (!cell) return sceneError(404, MISSING_RESOURCE);
  return new Response(cell, { headers });
}

async function materialResponse(index: FmVenueIndex, resourceIndex: number): Promise<Response> {
  const material = index.materials[resourceIndex];
  if (!material) return sceneError(404, MISSING_RESOURCE);
  if (material instanceof Blob) return new Response(material, { headers });
  try {
    return new Response(await texturedMaterial(index, material), { headers });
  } catch {
    return new Response(flatMaterial(material), { headers });
  }
}

async function baseTileResponse(index: FmVenueIndex, mesh: BaseTileMesh): Promise<Response> {
  const tile = await decodeSceneOnPool("fm-base-tile", { binZip: index.binZip, dedupe: index.dedupe, parts: mesh.parts });
  return new Response(packet(append => ({
    positions: append(tile.positions),
    indices: append(tile.indices),
    indexBytes: tile.indexBytes,
    ...(tile.uvs ? { uvs: append(tile.uvs) } : {}),
    groups: tile.groups,
  })), { headers });
}

async function singleMeshResponse(index: FmVenueIndex, mesh: SingleMesh): Promise<Response> {
  const decoded = await decodeSceneOnPool("fm-mesh", {
    binZip: index.binZip,
    dedupe: index.dedupe,
    member: mesh.member,
    meshIndex: mesh.meshIndex,
    reverse: mesh.reverse,
    mirrorX: index.mirrorX,
    ...(mesh.uv ? { uv: true as const } : {}),
  });
  return new Response(packet(append => ({
    positions: append(decoded.positions),
    indices: append(decoded.indices),
    indexBytes: decoded.indexBytes,
    ...(decoded.uvs ? { uvs: append(decoded.uvs) } : {}),
    groups: [{
      material: mesh.material,
      start: 0,
      count: decoded.indices.length,
      ...(mesh.kerb ? { kerb: true } : {}),
      ...(mesh.tree ? { tree: true } : {}),
    }],
  })), { headers });
}

async function meshResponse(index: FmVenueIndex, resourceIndex: number): Promise<Response> {
  const mesh = index.meshes[resourceIndex];
  if (!mesh) return sceneError(404, MISSING_RESOURCE);
  try {
    return "parts" in mesh ? await baseTileResponse(index, mesh) : await singleMeshResponse(index, mesh);
  } catch {
    return sceneError(422, "Cannot decode Forza Motorsport scene resource");
  }
}

export function fmSceneResources(index: FmVenueIndex): SceneResources {
  return {
    directory: index.directory,
    async resource(kind, id) {
      if (kind === "cell") return cellResponse(index, id);
      if (kind !== "mesh" && kind !== "material") return sceneError(400, INVALID_RESOURCE);
      if (!/^(?:0|[1-9]\d*)$/.test(id)) return sceneError(400, INVALID_RESOURCE);
      const resourceIndex = Number(id);
      return kind === "material" ? materialResponse(index, resourceIndex) : meshResponse(index, resourceIndex);
    },
  };
}
