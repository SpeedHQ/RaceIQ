import { packetHeaders, sceneError, sceneHeaders } from "../scene-engine/packet";
import { GROUND_BORDER_PX, GROUND_SOURCE_PX, GROUND_TILE_PX, groundTilePath, type GroundField } from "./ground";
import { encodeRgbPng } from "./png";
import { decodeColorTexture } from "./texture";

const tileId = /^(-?\d+)_(-?\d+)$/;

/** One aerial-photo tile as a PNG with its overlap border cropped; null when it cannot be decoded. CPU-heavy. */
export function groundTilePng(archive: { read(path: string): Buffer }, map: string, x: number, z: number): Buffer | null {
  const decoded = decodeColorTexture(archive.read, groundTilePath(map, x, z), GROUND_SOURCE_PX);
  if (!decoded || decoded.width !== GROUND_SOURCE_PX || decoded.height !== GROUND_SOURCE_PX) return null;
  return encodeRgbPng(decoded.rgba, decoded.width, GROUND_BORDER_PX, GROUND_BORDER_PX, GROUND_TILE_PX, GROUND_TILE_PX);
}

/**
 * The ground's heights (`id` "heights", raw little-endian float32) or one aerial-photo tile as a PNG with
 * its overlap border cropped, or an error response. `tilePng` renders a tile off the calling thread.
 */
export async function groundResponse(
  ground: GroundField,
  id: string,
  tilePng: (x: number, z: number) => Promise<ArrayBuffer | null>,
): Promise<Response> {
  if (id === "heights") {
    const { heights } = ground;
    return new Response(new Uint8Array(heights.buffer, heights.byteOffset, heights.byteLength), {
      headers: packetHeaders,
    });
  }
  const match = tileId.exec(id);
  if (!match || !ground.tiles.some(([x, z]) => x === Number(match[1]) && z === Number(match[2]))) {
    return sceneError(404, "EVO ground tile not found");
  }
  try {
    const png = await tilePng(Number(match[1]), Number(match[2]));
    if (!png) return sceneError(422, "Cannot decode EVO ground tile");
    return new Response(png, { headers: { ...sceneHeaders, "Content-Type": "image/png" } });
  } catch {
    return sceneError(422, "Cannot decode EVO ground tile");
  }
}
