// Browser import specs check that an import succeeds and shows up in the UI;
// lap-detection correctness lives in Bun tests. These cuts keep one complete
// lap plus the boundary crossing before it, so each import detects a single
// lap instead of a whole session.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gunzipSync } from "node:zlib";

const SESSIONS = resolve(import.meta.dirname, "../../../test-fixtures/artifacts/sessions");

type TrimmedCapture = { name: string; mimeType: string; buffer: Buffer };

/** Frames 7,900–11,200 of the FM dump fixture: the end of lap 0 and all of lap 1. */
export function fmOneLapDump(): TrimmedCapture {
  const source = gunzipSync(readFileSync(resolve(SESSIONS, "fm-2023-2026-04-09T21-55-03-186Z.bin.gz")));
  const [first, last] = [7_900, 11_200];
  let offset = 0;
  let start = 0;
  let frame = 0;
  for (; frame < last && offset + 4 <= source.length; frame++) {
    if (frame === first) start = offset;
    offset += 4 + source.readUInt32LE(offset);
  }
  if (frame !== last) throw new Error(`FM dump fixture has ${frame} frames; the one-lap cut needs ${last}`);
  return { name: "fm-2023-one-lap.bin", mimeType: "application/octet-stream", buffer: source.subarray(start, offset) };
}

/** Records 6,400–14,400 of the Navarra IBT: the end of lap 0 and all of lap 1. */
export function iracingOneLapIbt(): TrimmedCapture {
  const source = readFileSync(resolve(SESSIONS, "iracing-navarra-mx5-2026-10-19.ibt"));
  const [first, last] = [6_400, 14_400];
  const rowLength = source.readInt32LE(36);
  const dataOffset = source.readInt32LE(20) + source.readInt32LE(16);
  const buffer = Buffer.concat([
    source.subarray(0, dataOffset),
    source.subarray(dataOffset + first * rowLength, dataOffset + last * rowLength),
  ]);
  buffer.writeInt32LE(1, 136);
  buffer.writeInt32LE(last - first, 140);
  return { name: "iracing-navarra-mx5-one-lap.ibt", mimeType: "application/octet-stream", buffer };
}
