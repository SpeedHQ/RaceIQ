import type { FmVenueIndex } from "./fm-scene/venue";
import { decodeSceneOnPool } from "./scene-engine/scene-decode-pool";
import { packet, packetHeaders as headers, sceneError, type SceneResources } from "./scene-engine/packet";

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
          return new Response(material, { headers });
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
              groups: tile.groups,
            })), { headers });
          }
          const decoded = await decodeSceneOnPool("fm-mesh", {
            binZip: index.binZip,
            dedupe: index.dedupe,
            member: mesh.member,
            meshIndex: mesh.meshIndex,
            reverse: mesh.reverse,
          });
          return new Response(packet(append => ({
            positions: append(decoded.positions),
            indices: append(decoded.indices),
            indexBytes: decoded.indexBytes,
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
