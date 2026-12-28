import { readFileSync } from "node:fs";
import { resolve } from "node:path";

interface CaptureManifestChunk {
  path: string;
  firstOrdinal: number;
}

/** Lists the capture chunks of a session directory in recording order. */
export function readManifestChunks(dir: string): CaptureManifestChunk[] {
  const manifest = JSON.parse(readFileSync(resolve(dir, "capture-manifest.json"), "utf8")) as { chunks: CaptureManifestChunk[] };
  return manifest.chunks.sort((a, b) => a.firstOrdinal - b.firstOrdinal);
}
