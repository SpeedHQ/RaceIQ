import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** Most frames a lap can carry from before the game reset its lap clock. */
export const MAX_CARRIED_FRAMES = 8;

export interface CarriedLapFrames {
  /** Leading frames still timed on the previous lap's clock. */
  count: number;
  /** Previous lap's clock reading at the line: the game's reported lap time. */
  lineClock: number;
}

/**
 * Frames at the start of a lap that crossed the line before the game reset its lap
 * clock. They still carry the previous lap's clock; the game's reported time for that
 * lap, published on the reset frame, is where the line was.
 */
export function findCarriedLapFrames<T>(
  frames: readonly T[],
  lapClock: (frame: T) => number | null,
  lastLapTime: (frame: T) => number | null,
): CarriedLapFrames | null {
  const last = Math.min(frames.length - 1, MAX_CARRIED_FRAMES);
  let before = frames.length > 0 ? lapClock(frames[0]!) : null;
  for (let index = 1; index <= last; index++) {
    const clock = lapClock(frames[index]!);
    if (before !== null && clock !== null && before >= 5 && clock <= 2) {
      const lineClock = lastLapTime(frames[index]!);
      const first = lapClock(frames[0]!);
      return lineClock !== null && lineClock > 0 && first !== null && first > lineClock ? { count: index, lineClock } : null;
    }
    before = clock;
  }
  return null;
}

export function carriedLapFrames(packets: readonly TelemetryPacket[]): CarriedLapFrames | null {
  return findCarriedLapFrames(packets, packet => packet.CurrentLap, packet => packet.LastLap);
}

/**
 * Seconds since the lap's line crossing for each frame: the native lap clock,
 * with carried frames timed past the previous lap's reported time.
 */
export function lapClockSeconds(packets: readonly TelemetryPacket[]): Float64Array {
  const clock = new Float64Array(packets.length);
  for (let index = 0; index < packets.length; index++) clock[index] = packets[index]!.CurrentLap;
  const carried = carriedLapFrames(packets);
  if (carried) for (let index = 0; index < carried.count; index++) clock[index] -= carried.lineClock;
  return clock;
}
