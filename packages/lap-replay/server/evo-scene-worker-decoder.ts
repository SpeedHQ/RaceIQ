import type { EvoSceneDecoder } from "./evo-scene-resources";
import { decodeSceneOnPool } from "./scene-engine/scene-job-tokens";

/** Decodes assets of the archive at `archive` on the backend worker pool; `colorSize` overrides the longest side of colour textures. */
export function workerDecoder(archive: string, colorSize?: number): EvoSceneDecoder {
  return async (kind, path) => {
    const { meta, body } = await decodeSceneOnPool("evo-asset", { archive, kind, path, colorSize });
    return { meta, parts: [body] };
  };
}
