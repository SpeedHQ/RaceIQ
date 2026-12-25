interface Reader {
  ok<T = unknown>(id: any): T | undefined;
}

export interface TimedRaceClock {
  lap?: number;
  previousMs?: number;
  started: boolean;
  expired: boolean;
}

export const createTimedRaceClock = (): TimedRaceClock => ({ started: false, expired: false });

const EXPIRED_MS = 1_000;
const CLOCK_RESTART_MS = 60_000;
/** The lobby wait restarts the clock too, at 90 s; a shorter race is picked up from lap 2. */
const MIN_RACE_LENGTH_MS = 180_000;

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** AC Evo online races run to time but report `is-timed-race` false with zero total laps. */
export const runsToTime = (frame: Reader): boolean =>
  frame.ok("race.is-timed-race") === true || frame.ok("timing.total-laps") === 0;

/** iRacing reports this many laps, or none, when the race has no lap limit. */
const UNLIMITED_LAPS = 32_767;
const UNLIMITED_SESSION_S = 604_800;

export const lapLimit = (frame: Reader): number | undefined => {
  const total = frame.ok("timing.total-laps");
  return finite(total) && Number.isInteger(total) && total > 0 && total < UNLIMITED_LAPS ? total : undefined;
};

/** Seconds left on the session clock, or undefined when the session has no time limit. */
export const limitedSessionSeconds = (frame: Reader): number | undefined => {
  const seconds = frame.ok("timing.session-time-remain");
  return finite(seconds) && seconds >= 0 && seconds < UNLIMITED_SESSION_S ? seconds : undefined;
};

const followLap = (clock: TimedRaceClock, lap: number | undefined): void => {
  if (lap !== undefined && clock.lap !== undefined && lap < clock.lap) Object.assign(clock, createTimedRaceClock(), { previousMs: undefined });
  clock.lap = lap ?? clock.lap;
};

/**
 * Race time left in ms, or undefined while the race has not started or its time is up.
 * AC Evo runs one clock through every phase: the wait for players, below zero on the way to the start,
 * the race length from green, then an overtime countdown for the field once that reaches zero.
 */
export const stepTimedRaceClock = (clock: TimedRaceClock, frame: Reader): number | undefined => {
  const lapValue = frame.ok("timing.lap-number");
  followLap(clock, finite(lapValue) ? lapValue : undefined);
  const leftMs = frame.ok("timing.session-time-left-ms");
  if (!finite(leftMs)) return undefined;
  const restarted = clock.previousMs !== undefined && leftMs - clock.previousMs > CLOCK_RESTART_MS;
  clock.previousMs = leftMs;
  const racedALap = (clock.lap ?? 0) >= 2;
  const wentGreen = restarted && leftMs >= MIN_RACE_LENGTH_MS;
  const timed = runsToTime(frame);
  if (timed && racedALap && clock.started && (restarted || leftMs <= EXPIRED_MS)) clock.expired = true;
  if (!racedALap && leftMs <= EXPIRED_MS) clock.started = false;
  clock.started ||= racedALap || wentGreen || frame.ok("race.is-timed-race") === true;
  return timed && clock.started && !clock.expired && leftMs > 0 ? leftMs : undefined;
};
