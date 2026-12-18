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
  // to qualifying. Online timed races also report is_timed_race=false and total_lap=0,
  // but only a race counts session laps; qualifying keeps current_lap at 0.
  const timed = staticBuf.readUInt8(STATIC_EVO.is_timed_race.offset) !== 0;
  const sessionState = GRAPHICS_EVO.session_state_base.offset;
  const totalLaps = graphicsBuf.readInt32LE(sessionState + SESSION_STATE.total_lap);
  const currentLap = graphicsBuf.readInt32LE(sessionState + SESSION_STATE.current_lap);
  return timed || totalLaps > 0 || currentLap > 0 ? type : "unknown";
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
