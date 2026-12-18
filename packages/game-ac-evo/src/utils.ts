/**
 * AC Evo utility functions for reading C struct data from buffers.
 *
 * AC Evo v0.6 uses char[N] (single-byte ASCII/UTF-8) for strings, unlike ACC
 * which used wchar_t[N] (UTF-16LE). Two separate readers live in this project.
 */

import { ACEVO_SESSION_TYPE_NAMES, GRAPHICS_EVO, SESSION_STATE, STATIC_EVO, acEvoSessionTypeFromName } from "@raceiq/capture-formats/ac-evo/structs";

export function resolveAcEvoSessionType(staticBuf: Buffer, graphicsBuf: Buffer): string {
  const name = readCString(staticBuf, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.size);
  const type = acEvoSessionTypeFromName(name) ?? ACEVO_SESSION_TYPE_NAMES[staticBuf.readInt32LE(STATIC_EVO.session.offset)] ?? "unknown";
  if (type !== "race") return type;
  // AC Evo 0.10 leaves the static page on "Race" when an online server cycles back
  // to qualifying; a real race is always either timed or has a lap count.
  const timed = staticBuf.readUInt8(STATIC_EVO.is_timed_race.offset) !== 0;
  const totalLaps = graphicsBuf.readInt32LE(GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.total_lap);
  return timed || totalLaps > 0 ? type : "unknown";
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
