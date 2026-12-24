import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { readLMUFramesFromBuffer } from "./dump-decoder";

export * from "./dump-decoder";

/** Read processed source frames from LMU dump captures (`.riqdump`, legacy `.bin`, gzipped or not). */
export function readLMUFrames(filePath: string, limit?: number): Buffer[] {
  const raw = readFileSync(filePath);
  const gzipped = filePath.endsWith(".gz") || (raw.length > 2 && raw[0] === 0x1f && raw[1] === 0x8b);
  const bytes = gzipped ? Buffer.from(gunzipSync(raw)) : Buffer.from(raw);
  return readLMUFramesFromBuffer(bytes, limit);
}
