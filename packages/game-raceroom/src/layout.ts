// Packed r3e_shared layout, version 3.6.
// https://github.com/kwstudios-sweden/r3e-api/blob/master/sample-c/src/r3e.h
export const RACEROOM_MAPPING = "$R3E";
export const RACEROOM_MEMORY_SIZE = 44_024;

export function hasSupportedRaceRoomLayout(snapshot: Buffer): boolean {
  return snapshot.length === RACEROOM_MEMORY_SIZE
    && snapshot.readInt32LE(0) === 3
    && snapshot.readInt32LE(4) === 6
    && snapshot.readInt32LE(8) === 2008
    && snapshot.readInt32LE(12) === 328;
}
