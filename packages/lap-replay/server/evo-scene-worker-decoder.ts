import type { EvoSceneDecoder } from "./evo-scene-resources";
import { decodeSceneOnPool } from "./scene-engine/scene-job-tokens";

/** Decodes assets of the archive at `archive` on the backend worker pool. */
export function workerDecoder(archive: string): EvoSceneDecoder {
  return async (kind, path) => {
    const { meta, body } = await decodeSceneOnPool("evo-asset", { archive, kind, path });
    return { meta, parts: [body] };
  };
}
