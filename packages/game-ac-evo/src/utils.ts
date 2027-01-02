/**
 * AC Evo utility functions for reading C struct data from buffers.
 *
 * AC Evo v0.6 uses char[N] (single-byte ASCII/UTF-8) for strings, unlike ACC
 * which used wchar_t[N] (UTF-16LE). Two separate readers live in this project.
 */

import { ACEVO_SESSION_TYPE_NAMES, GRAPHICS_EVO, SESSION_STATE, STATIC_EVO, acEvoSessionTypeFromName } from "@raceiq/capture-formats/ac-evo/structs";

const RUNNING_SESSION_PHASE = "Session";

export function resolveAcEvoSessionType(staticBuf: Buffer, graphicsBuf: Buffer): string {
  const name = readCString(staticBuf, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.size);
  const type = acEvoSessionTypeFromName(name) ?? ACEVO_SESSION_TYPE_NAMES[staticBuf.readInt32LE(STATIC_EVO.session.offset)] ?? "unknown";
  if (type !== "race") return type;
  // AC Evo 0.10 leaves the static page on "Race" when an online server cycles back
  // to qualifying. Online races also report is_timed_race=false and total_lap=0, and
  // current_lap can stay 0 for the whole running phase. Qualifying cycles pass through
  // waiting phases, so only the running "Session" phase with time left proves an online race.
  const timed = staticBuf.readUInt8(STATIC_EVO.is_timed_race.offset) !== 0;
  const sessionState = GRAPHICS_EVO.session_state_base.offset;
  const totalLaps = graphicsBuf.readInt32LE(sessionState + SESSION_STATE.total_lap);
  const currentLap = graphicsBuf.readInt32LE(sessionState + SESSION_STATE.current_lap);
  if (timed || totalLaps > 0 || currentLap > 0) return type;
  const online = staticBuf.readUInt8(STATIC_EVO.is_online.offset) !== 0;
  const phase = readCString(graphicsBuf, sessionState + SESSION_STATE.phase_name, 33);
  const timeLeftMs = graphicsBuf.readInt32LE(sessionState + SESSION_STATE.time_left_ms);
  return online && phase === RUNNING_SESSION_PHASE && timeLeftMs > 0 ? type : "unknown";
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

const NO_LAP_TIME_MS = 0x7fffffff;
const lapSeconds = (rawMs: number): number => rawMs > 0 && rawMs !== NO_LAP_TIME_MS ? rawMs / 1000 : 0;

/** While a session loads, the page still holds the laps of the one before it, but the distance already starts again at zero. */
export function readAcEvoLaps(graphics: Buffer): { completedLaps: number; currentLapS: number; lastLapS: number; bestLapS: number } {
  const completedLaps = graphics.readInt32LE(GRAPHICS_EVO.total_lap_count.offset);
  if (completedLaps > 0 && graphics.readFloatLE(GRAPHICS_EVO.current_km.offset) === 0) return { completedLaps: 0, currentLapS: 0, lastLapS: 0, bestLapS: 0 };
  return {
    completedLaps,
    currentLapS: lapSeconds(graphics.readInt32LE(GRAPHICS_EVO.current_lap_time_ms.offset)),
    lastLapS: lapSeconds(graphics.readInt32LE(GRAPHICS_EVO.last_laptime_ms.offset)),
    bestLapS: lapSeconds(graphics.readInt32LE(GRAPHICS_EVO.best_laptime_ms.offset)),
  };
}
