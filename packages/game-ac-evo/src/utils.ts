/**
 * AC Evo utility functions for reading C struct data from buffers.
 *
 * AC Evo v0.6 uses char[N] (single-byte ASCII/UTF-8) for strings, unlike ACC
 * which used wchar_t[N] (UTF-16LE). Two separate readers live in this project.
 */

import { ACEVO_SESSION_TYPE_NAMES, acEvoSessionTypeFromName } from "@raceiq/capture-formats/ac-evo/structs";
import { isAcEvoTouristLayout } from "@raceiq/game-ac-evo-metadata/identity";

export function resolveAcEvoSessionType(code: number, name: string): string {
  return acEvoSessionTypeFromName(name) ?? ACEVO_SESSION_TYPE_NAMES[code] ?? "unknown";
}

/** Read a null-terminated single-byte string from a buffer (char[maxBytes]). */
export function readCString(buf: Buffer, offset: number, maxBytes: number): string {
  const slice = buf.slice(offset, offset + maxBytes);
  let end = slice.length;
  for (let i = 0; i < slice.length; i++) {
    if (slice[i] === 0) {
      end = i;
      break;
    }
  }
  return slice.slice(0, end).toString("utf8");
}

/** Tourist-layout world X is mirrored relative to the Eifel world and the Nordschleife SVG; other layouts are canonical. */
export function acEvoWorldXSign(trackName: string, trackConfiguration: string): 1 | -1 {
  return isAcEvoTouristLayout({ trackName, trackConfiguration }) ? -1 : 1;
}
