import { m } from "@raceiq/client-platform/messages";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { BIG_BRAKE_ERROR_M, type CornerAdvice, type Habit, type HabitId, lapGap, TOLERANCE_KMH, TOLERANCE_M } from "./coaching-model";

export type SpeedUnits = Pick<ReturnType<typeof useUnits>, "speed" | "speedLabel">;
type LapPoint = CornerAdvice["brake"];

const KMH_PER_MPS = 3.6;

export const metres = (distance: number) => m.racing_line_profile_metres({ value: Math.round(distance) });
const speedValue = (kmh: number, units: SpeedUnits) => Math.round(units.speed(kmh / KMH_PER_MPS));
export const speedText = (kmh: number, units: SpeedUnits) => `${speedValue(kmh, units)} ${units.speedLabel}`;

const gapOf = ({ target, yours }: LapPoint, lapLength: number) => (target === null || yours === null ? null : lapGap(target, yours, lapLength));

export function differsFromTarget(point: LapPoint, lapLength: number): boolean {
  const gap = gapOf(point, lapLength);
  return gap !== null && Math.abs(gap) >= TOLERANCE_M;
}

/** Where the suggested line has a point, and how far the driver has to move theirs: "126 m, 60 m later". */
export function targetPointText(point: LapPoint, lapLength: number): string {
  if (point.target === null) return "";
  const gap = gapOf(point, lapLength);
  if (gap === null) return metres(point.target);
  const distance = Math.round(Math.abs(gap));
  const move = Math.abs(gap) < TOLERANCE_M ? m.coaching_gap_none() : gap < 0 ? m.coaching_gap_later({ distance }) : m.coaching_gap_sooner({ distance });
  return `${metres(point.target)}, ${move}`;
}

const HABIT_TITLES: Record<HabitId, () => string> = {
  "brake-early": m.coaching_habit_brake_early,
  "over-slow": m.coaching_habit_over_slow,
  "brake-late": m.coaching_habit_brake_late,
  "off-track": m.coaching_habit_off_track,
  "throttle-late": m.coaching_habit_throttle_late,
};

export const habitTitle = (id: HabitId) => HABIT_TITLES[id]();

export function habitTip({ id, average }: Habit): string {
  switch (id) {
    case "brake-early": return average >= BIG_BRAKE_ERROR_M ? m.coaching_tip_brake_early_stepwise() : m.coaching_tip_brake_early();
    case "over-slow": return m.coaching_tip_over_slow();
    case "brake-late": return m.coaching_tip_brake_late();
    case "off-track": return m.coaching_tip_off_track();
    case "throttle-late": return m.coaching_tip_throttle_late();
  }
}

/** The size of a habit as its number and the words after it. */
export function habitAmount({ id, average, corners }: Habit, units: SpeedUnits): { value: string; unit: string } {
  if (id === "off-track") return { value: String(corners.length), unit: corners.length === 1 ? m.coaching_corner_one() : m.coaching_corner_other() };
  const unit = id === "over-slow" ? units.speedLabel : "m";
  return {
    value: String(id === "over-slow" ? speedValue(average, units) : Math.round(average)),
    unit: corners.length === 1 ? unit : m.coaching_on_average({ unit }),
  };
}

export function cornerReason({ habit, brake, minSpeed }: CornerAdvice, lapLength: number): string {
  const tooSlow = minSpeed.target !== null && minSpeed.yours !== null && minSpeed.yours - minSpeed.target <= -TOLERANCE_KMH;
  const brakeRight = !differsFromTarget(brake, lapLength);
  switch (habit) {
    case "off-track": return m.coaching_reason_off_track();
    case "brake-early": return tooSlow ? m.coaching_reason_brake_early_slow() : m.coaching_reason_brake_early();
    case "brake-late": return tooSlow ? m.coaching_reason_brake_late_slow() : m.coaching_reason_brake_late();
    case "over-slow": return brakeRight ? m.coaching_reason_over_slow() : m.coaching_reason_slow();
    case "throttle-late": return brakeRight && !tooSlow ? m.coaching_reason_throttle_late() : m.coaching_reason_throttle();
    case null: return minSpeed.yours === null ? m.racing_line_no_apex_data() : m.coaching_reason_close();
  }
}

interface NextLapStep { id: "brake" | "speed" | "throttle"; title: string; detail: string; right: boolean }

function brakeStep(brake: LapPoint, lapLength: number): NextLapStep | null {
  const gap = gapOf(brake, lapLength);
  if (brake.target === null || gap === null) return null;
  const distance = Math.round(Math.abs(gap));
  const right = Math.abs(gap) < TOLERANCE_M;
  const early = gap <= -BIG_BRAKE_ERROR_M ? m.coaching_step_brake_early_stepwise({ distance }) : m.coaching_step_brake_early({ distance });
  return {
    id: "brake", right,
    title: m.coaching_step_brake({ distance: Math.round(brake.target) }),
    detail: right ? m.coaching_step_brake_right() : gap < 0 ? early : m.coaching_step_brake_late({ distance }),
  };
}

function speedStep({ target, yours }: CornerAdvice["minSpeed"], units: SpeedUnits): NextLapStep | null {
  if (target === null || yours === null) return null;
  const right = yours - target > -TOLERANCE_KMH;
  const speed = speedText(yours, units);
  return {
    id: "speed", right,
    title: m.coaching_step_speed({ speed: speedText(target, units) }),
    detail: right ? m.coaching_step_speed_right({ speed }) : m.coaching_step_speed_slow({ speed }),
  };
}

function throttleStep(throttle: LapPoint, lapLength: number): NextLapStep | null {
  const gap = gapOf(throttle, lapLength);
  if (throttle.target === null || gap === null) return null;
  const right = gap < TOLERANCE_M;
  return {
    id: "throttle", right,
    title: m.coaching_step_throttle({ distance: Math.round(throttle.target) }),
    detail: right ? m.coaching_step_throttle_right() : m.coaching_step_throttle_late({ distance: Math.round(gap) }),
  };
}

/** What to do in the corner next lap. A step whose point is missing is left out. */
export function nextLapSteps({ brake, minSpeed, throttle }: CornerAdvice, lapLength: number, units: SpeedUnits): NextLapStep[] {
  return [brakeStep(brake, lapLength), speedStep(minSpeed, units), throttleStep(throttle, lapLength)].filter((step) => step !== null);
}
