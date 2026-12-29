import type { GameId } from "@raceiq/shared/games/ids";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const PIT_STATUSES: Record<string, true> = { in_pit: true, pit_lane: true, pit: true, "pit-stall": true };
const CAUTION_STATUSES: Record<string, true> = { yellow: true, red: true, caution: true };
export const IRSDK_FLAGS = {
  checkered: 0x1,
  white: 0x2,
  red: 0x10,
  yellow: 0x8,
  blue: 0x20,
  debris: 0x40,
  yellowWaving: 0x100,
  oneLapToGreen: 0x200,
  caution: 0x4000,
  cautionWaving: 0x8000,
  black: 0x10000,
  disqualify: 0x20000,
  furled: 0x80000,
  repair: 0x100000,
} as const;

// Local yellows are excluded: racing continues elsewhere on track. One lap to green is still pace-car running.
const SESSION_FLAG_CAUTION_MASK = IRSDK_FLAGS.red | IRSDK_FLAGS.caution | IRSDK_FLAGS.cautionWaving | IRSDK_FLAGS.oneLapToGreen;

export const CAUTION_SEMANTIC_IDS = ["race.safety-car-status", "race.flag-status", "session.session-flags", "race.yellow-flag-state"] as const;
const LMU_FULL_COURSE_YELLOW_STATES: Record<number, true> = { 1: true, 2: true, 3: true, 4: true, 5: true, 7: true };

export const isPitStatus = (value: unknown): boolean => value === true || (typeof value === "string" && Object.hasOwn(PIT_STATUSES, value.toLowerCase()));

// iRacing session state 4 is racing; its formation states are warmup (2) and parade laps (3) only.
export const isFormationPhase = (game: GameId, phase: unknown): boolean =>
  phase === 2 || phase === 3 || (phase === 4 && game !== "iracing");

export const isCautionStatus = (semanticId: string, value: unknown): boolean => {
  if (semanticId === "race.safety-car-status") return finite(value) ? value !== 0 : value === true;
  if (semanticId === "race.yellow-flag-state") return finite(value) && Object.hasOwn(LMU_FULL_COURSE_YELLOW_STATES, value);
  if (semanticId === "session.session-flags") return finite(value) && (value & SESSION_FLAG_CAUTION_MASK) !== 0;
  return typeof value === "string" ? Object.hasOwn(CAUTION_STATUSES, value.toLowerCase()) : value === true;
};

export const outOfPits = (value: unknown): boolean => value === false || value === "out";
