import type { EvoSceneDecoder } from "./evo-scene-resources";
import { decodeOnPool } from "./scene-engine/decode-pool";

/** Decodes assets of the archive at `archive` on the decode worker pool. */
export function workerDecoder(archive: string): EvoSceneDecoder {
  return async (kind, path) => {
    const { meta, body } = await decodeOnPool("evo-asset", { archive, kind, path });
    return { meta, parts: [body] };
  };
}
