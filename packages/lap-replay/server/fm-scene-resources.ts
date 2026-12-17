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
export function fmSceneResources(index: FmVenueIndex): SceneResources {
  return {
    directory: index.directory,
    async resource(kind, id) {
      if (kind === "cell") {
        if (id !== "base" && !/^-?\d+,-?\d+$/.test(id)) return sceneError(400, "Invalid Forza Motorsport scene resource");
        const cell = index.cells.get(id);
        if (!cell) return sceneError(404, "Forza Motorsport scene resource not found");
        return new Response(cell, { headers });
      }
      if (kind === "mesh" || kind === "material") {
        if (!/^(?:0|[1-9]\d*)$/.test(id)) return sceneError(400, "Invalid Forza Motorsport scene resource");
        const resourceIndex = Number(id);
        if (kind === "material") {
          const material = index.materials[resourceIndex];
          if (!material) return sceneError(404, "Forza Motorsport scene resource not found");
          if (material instanceof Blob) return new Response(material, { headers });
          try {
            return new Response(await texturedMaterial(index, material), { headers });
          } catch {
            return new Response(flatMaterial(material), { headers });
          }
        }
        const mesh = index.meshes[resourceIndex];
        if (!mesh) return sceneError(404, "Forza Motorsport scene resource not found");
        try {
          if ("parts" in mesh) {
            const tile = await decodeSceneOnPool("fm-base-tile", { binZip: index.binZip, dedupe: index.dedupe, parts: mesh.parts });
            return new Response(packet(append => ({
              positions: append(tile.positions),
              indices: append(tile.indices),
              indexBytes: tile.indexBytes,
              ...(tile.uvs ? { uvs: append(tile.uvs) } : {}),
              groups: tile.groups,
            })), { headers });
          }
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
        } catch {
          return sceneError(422, "Cannot decode Forza Motorsport scene resource");
        }
      }
      return sceneError(400, "Invalid Forza Motorsport scene resource");
    },
  };
}
