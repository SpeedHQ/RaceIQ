import type { GameId } from "@raceiq/shared/games/ids";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";

/** Most frames a lap can carry from before the game reset its lap clock. */
export const MAX_CARRIED_FRAMES = 8;

/** Games whose position wraps a frame or two before the lap clock resets. */
const CARRIED_FRAME_GAMES: Partial<Record<GameId, true>> = { acc: true, "ac-evo": true };

export function hasCarriedFrames(gameId: string | undefined): boolean {
  return gameId !== undefined && CARRIED_FRAME_GAMES[gameId as GameId] === true;
}

export interface CarriedLapFrames {
  /** Leading frames still timed on the previous lap's clock. */
  count: number;
  /** Previous lap's clock reading at the line: the game's reported lap time, or an estimate when it is unusable. */
  lineClock: number;
}

function estimateLineClock<T>(frames: readonly T[], lapClock: (frame: T) => number | null, resetIndex: number): number {
  const last = lapClock(frames[resetIndex - 1]!) ?? 0;
  const earlier = resetIndex >= 2 ? lapClock(frames[resetIndex - 2]!) : null;
  const interval = earlier !== null ? last - earlier : resetIndex + 1 < frames.length
    ? (lapClock(frames[resetIndex + 1]!) ?? NaN) - (lapClock(frames[resetIndex]!) ?? NaN)
    : 0;
  return last + (Number.isFinite(interval) && interval > 0 ? interval : 0);
}

/**
 * Frames at the start of a lap that crossed the line before the game reset its lap
 * clock. They still carry the previous lap's clock; the game's reported time for that
 * lap, published on the reset frame, is where the line was. Without a usable reported
 * time the line is placed one frame interval after the last carried frame.
 * Only Kunos games carry frames; any other game returns null.
 */
export function findCarriedLapFrames<T>(
  gameId: string | undefined,
  frames: readonly T[],
  lapClock: (frame: T) => number | null,
  lastLapTime: (frame: T) => number | null,
): CarriedLapFrames | null {
  if (!hasCarriedFrames(gameId)) return null;
  const last = Math.min(frames.length - 1, MAX_CARRIED_FRAMES);
  const first = frames.length > 0 ? lapClock(frames[0]!) : null;
  let before = first;
  for (let index = 1; index <= last; index++) {
    const clock = lapClock(frames[index]!);
    if (before !== null && clock !== null && before >= 5 && clock <= 2) {
      const reported = lastLapTime(frames[index]!);
      const usable = reported !== null && reported > 0 && first !== null && first > reported;
      return { count: index, lineClock: usable ? reported : estimateLineClock(frames, lapClock, index) };
    }
    before = clock;
  }
  return null;
}

export function carriedLapFrames(packets: readonly TelemetryPacket[]): CarriedLapFrames | null {
  return findCarriedLapFrames(packets[0]?.gameId, packets, packet => packet.CurrentLap, packet => packet.LastLap);
}

/**
 * Seconds since the lap's line crossing for each frame: the native lap clock,
 * with Kunos carried frames timed before the line. Other games return the native clock.
 */
export function lapClockSeconds(packets: readonly TelemetryPacket[]): Float64Array {
  const clock = new Float64Array(packets.length);
  for (let index = 0; index < packets.length; index++) clock[index] = packets[index]!.CurrentLap;
  const carried = carriedLapFrames(packets);
  if (carried) for (let index = 0; index < carried.count; index++) clock[index] -= carried.lineClock;
  return clock;
}

/**
 * Legacy Kunos recordings have no recorder clock, so their timestamps are the native lap clock.
 * Carried frames get the re-based clock so the timeline stays monotonic.
 */
export function rebaseLegacyTimestamps(packets: TelemetryPacket[]): boolean {
  const carried = carriedLapFrames(packets);
  if (!carried) return false;
  for (let index = 0; index < carried.count; index++) {
    const packet = packets[index]!;
    if (packet.extendedRaceIQ?.frameTimeMs === undefined) packet.TimestampMS = (packet.CurrentLap - carried.lineClock) * 1000;
  }
  return true;
}
