const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const PIT_STATUSES: Record<string, true> = { in_pit: true, pit_lane: true, pit: true, "pit-stall": true };
const CAUTION_STATUSES: Record<string, true> = { yellow: true, red: true, caution: true };
const SESSION_FLAG_CAUTION_MASK = (1 << 5) | (1 << 6) | (1 << 7) | (1 << 8) | (1 << 9);

export const CAUTION_SEMANTIC_IDS = ["race.safety-car-status", "race.flag-status", "session.session-flags", "race.yellow-flag-state"] as const;
const LMU_FULL_COURSE_YELLOW_STATES: Record<number, true> = { 1: true, 2: true, 3: true, 4: true, 5: true, 7: true };

export const isPitStatus = (value: unknown): boolean => value === true || (typeof value === "string" && Object.hasOwn(PIT_STATUSES, value.toLowerCase()));

export const isCautionStatus = (semanticId: string, value: unknown): boolean => {
  if (semanticId === "race.safety-car-status") return finite(value) ? value !== 0 : value === true;
  if (semanticId === "race.yellow-flag-state") return finite(value) && Object.hasOwn(LMU_FULL_COURSE_YELLOW_STATES, value);
  if (semanticId === "session.session-flags") return finite(value) && (value & SESSION_FLAG_CAUTION_MASK) !== 0;
  return typeof value === "string" ? Object.hasOwn(CAUTION_STATUSES, value.toLowerCase()) : value === true;
};

export const outOfPits = (value: unknown): boolean => value === false || value === "out";
