/**
 * AC Evo utility functions for reading C struct data from buffers.
 *
 * AC Evo v0.6 uses char[N] (single-byte ASCII/UTF-8) for strings, unlike ACC
 * which used wchar_t[N] (UTF-16LE). Two separate readers live in this project.
 */

import { ACEVO_SESSION_TYPE_NAMES, GRAPHICS_EVO, SESSION_STATE, STATIC_EVO, acEvoSessionTypeFromName } from "@raceiq/capture-formats/ac-evo/structs";

const RUNNING_SESSION_PHASE = "Session";
/** `Start_Spawn_On_Position`, `RollingStart_Green_Flag`; not `Waiting_For_Start`, which opens practice and qualifying. */
const RACE_START_PHASE = /Start_/;
const NO_START_LIGHT = -1;
const PHASE_NAME_BYTES = 33;
const UNSET_LAP_TIME_MS = 0x7fffffff;

export function readAcEvoSessionPhase(graphics: Buffer): string {
  return readCString(graphics, GRAPHICS_EVO.session_state_base.offset + SESSION_STATE.phase_name, PHASE_NAME_BYTES);
}

export function resolveAcEvoSessionType(staticBuf: Buffer, graphicsBuf: Buffer): string {
  const sessionState = GRAPHICS_EVO.session_state_base.offset;
  const phase = readAcEvoSessionPhase(graphicsBuf);
  const online = staticBuf.readUInt8(STATIC_EVO.is_online.offset) !== 0;
  // The static page can keep "Qualifying" for the whole race that follows on the same server.
  // In every recording, lights_on is -1 in all phases of an online race and 0 in other sessions.
  if (online && (RACE_START_PHASE.test(phase) || graphicsBuf.readInt32LE(sessionState + SESSION_STATE.lights_on) === NO_START_LIGHT)) return "race";
  const name = readCString(staticBuf, STATIC_EVO.session_name.offset, STATIC_EVO.session_name.size);
  const type = acEvoSessionTypeFromName(name) ?? ACEVO_SESSION_TYPE_NAMES[staticBuf.readInt32LE(STATIC_EVO.session.offset)] ?? "unknown";
  if (type !== "race") return type;
  // AC Evo 0.10 leaves the static page on "Race" when an online server cycles back
  // to qualifying. Online races also report is_timed_race=false and total_lap=0, and
  // current_lap can stay 0 for the whole running phase. Qualifying cycles pass through
  // waiting phases, so only the running "Session" phase with time left proves an online race.
  const timed = staticBuf.readUInt8(STATIC_EVO.is_timed_race.offset) !== 0;
  const totalLaps = graphicsBuf.readInt32LE(sessionState + SESSION_STATE.total_lap);
  const currentLap = graphicsBuf.readInt32LE(sessionState + SESSION_STATE.current_lap);
  if (timed || totalLaps > 0 || currentLap > 0) return type;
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

/** While a session loads, the page still holds the laps of the one before it, but the distance already starts again at zero. */
export function holdsPreviousSessionLaps(graphics: Buffer): boolean {
  return graphics.readInt32LE(GRAPHICS_EVO.total_lap_count.offset) > 0 && graphics.readFloatLE(GRAPHICS_EVO.current_km.offset) === 0;
}

export function resolveAcEvoCompletedLaps(rawCount: number, staleLaps: boolean): number {
  return staleLaps ? 0 : rawCount;
}

/**
 * Lap time in seconds, 0 while the game has not set it or still shows the last session.
 * The parsers read each field themselves, because the telemetry catalog traces a value to its source from there.
 */
export function resolveAcEvoLapSeconds(rawMs: number, staleLaps: boolean): number {
  return !staleLaps && rawMs > 0 && rawMs !== UNSET_LAP_TIME_MS ? rawMs / 1000 : 0;
}
