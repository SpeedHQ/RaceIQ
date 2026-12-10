import { evoSceneError, evoSceneHeaders } from "../evo-scene-resources";
import { GROUND_BORDER_PX, GROUND_SOURCE_PX, GROUND_TILE_PX, groundTilePath, type GroundField } from "./ground";
import { encodeRgbPng } from "./png";
import { decodeColorTexture } from "./texture";

const tileId = /^(-?\d+)_(-?\d+)$/;

/**
 * The ground's heights (`id` "heights", raw little-endian float32) or one aerial-photo tile as a PNG with
 * its overlap border cropped, or an error response.
 */
export function groundResponse(
  archive: { read(path: string): Buffer },
  ground: GroundField,
  id: string,
): Response {
  if (id === "heights") {
    const { heights } = ground;
    return new Response(new Uint8Array(heights.buffer, heights.byteOffset, heights.byteLength), {
      headers: { ...evoSceneHeaders, "Content-Type": "application/octet-stream" },
    });
  }
  const match = tileId.exec(id);
  if (!match || !ground.tiles.some(([x, z]) => x === Number(match[1]) && z === Number(match[2]))) {
    return evoSceneError(404, "EVO ground tile not found");
  }
  try {
    const decoded = decodeColorTexture(archive.read, groundTilePath(ground.map, Number(match[1]), Number(match[2])), GROUND_SOURCE_PX);
    if (!decoded || decoded.width !== GROUND_SOURCE_PX || decoded.height !== GROUND_SOURCE_PX) {
      return evoSceneError(422, "Cannot decode EVO ground tile");
    }
    const png = encodeRgbPng(decoded.rgba, decoded.width, GROUND_BORDER_PX, GROUND_BORDER_PX, GROUND_TILE_PX, GROUND_TILE_PX);
    return new Response(new Uint8Array(png), { headers: { ...evoSceneHeaders, "Content-Type": "image/png" } });
  } catch {
    return evoSceneError(422, "Cannot decode EVO ground tile");
  }
}
