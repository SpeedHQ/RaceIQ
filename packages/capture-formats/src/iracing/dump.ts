import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { iterateIRacingRawRecords, readIRacingFramesFromBuffer } from "./dump-decoder";
import type { IRacingRawRecord } from "./raw-dump";

export * from "./dump-decoder";
export * from "./raw-dump";

function readDumpBytes(filePath: string): Buffer {
  const raw = readFileSync(filePath);
  const gzipped = filePath.endsWith(".gz") || (raw.length > 2 && raw[0] === 0x1f && raw[1] === 0x8b);
  return gzipped ? gunzipSync(raw) : raw;
}

/**
 * Read processed iRacing source frames from a dump-mode recording (.riqdump or
 * legacy .bin, optionally gzipped). A zero frame count is treated as an
 * interrupted capture and scanned to the last complete record.
 */
export function readIRacingFrames(filePath: string, limit?: number): Buffer[] {
  return readIRacingFramesFromBuffer(readDumpBytes(filePath), limit);
}

/** Raw SDK records of a dump recording, for field discovery and reprocessing. */
export function readIRacingRawRecords(filePath: string): IRacingRawRecord[] {
  return [...iterateIRacingRawRecords(readDumpBytes(filePath))];
}
