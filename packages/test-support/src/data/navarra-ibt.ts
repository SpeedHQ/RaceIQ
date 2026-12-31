import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const NAVARRA_IBT = "packages/test-fixtures/artifacts/sessions/iracing-navarra-mx5-2026-10-19.ibt";

/**
 * `one` holds lap 1, whose time does not match its telemetry. `twoValid` holds laps 2 and 3, and runs long enough past
 * the line for lap 3 to count as complete.
 */
const CUTS = {
  one: { first: 6_400, last: 14_400, laps: 1 },
  twoValid: { first: 14_200, last: 29_900, laps: 2 },
} as const;

/** The Navarra IBT cut to a few laps, with the header counts to match. */
export function navarraIbt(root: string, cut: keyof typeof CUTS): Buffer<ArrayBuffer> {
  const source = readFileSync(resolve(root, NAVARRA_IBT));
  const { first, last, laps } = CUTS[cut];
  const rowLength = source.readInt32LE(36);
  const dataOffset = source.readInt32LE(20) + source.readInt32LE(16);
  const buffer = Buffer.concat([
    source.subarray(0, dataOffset),
    source.subarray(dataOffset + first * rowLength, dataOffset + last * rowLength),
  ]);
  buffer.writeInt32LE(laps, 136);
  buffer.writeInt32LE(last - first, 140);
  return buffer;
}
