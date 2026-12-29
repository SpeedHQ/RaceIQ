import type { CornerTarget, LapCornerComparison } from "@raceiq/shared/racing/tracks/racing-line-contract";

export type HabitId = "brake-early" | "over-slow" | "brake-late" | "off-track" | "throttle-late";
export interface CornerAdvice {
  corner: number;           // index in the racing line's corner list
  label: string;            // "T1"
  habit: HabitId | null;
  brake: { target: number | null; yours: number | null };      // lap distance, meters
  minSpeed: { target: number | null; yours: number | null };   // km/h
  apexDistance: number;
  throttle: { target: number | null; yours: number | null };   // lap distance, meters
}
export interface Habit { id: HabitId; average: number; corners: number[] }  // meters, km/h, or corner count
export interface CoachingModel { corners: CornerAdvice[]; habits: Habit[] }

export const TOLERANCE_M = 5;
export const TOLERANCE_KMH = 5;
export const BIG_BRAKE_ERROR_M = 20;

const KMH_PER_MPS = 3.6;

interface CornerDeltas { brake: number | null; speedKmh: number | null; throttle: number | null }

/** Signed way from `from` to `to` along the lap in meters, the short way round when it crosses the start line. */
export function lapGap(from: number, to: number, lapLength: number): number {
  const ahead = (((to - from) % lapLength) + lapLength) % lapLength;
  return ahead > lapLength / 2 ? ahead - lapLength : ahead;
}

function deltasOf(lap: LapCornerComparison | undefined): CornerDeltas {
  return {
    brake: lap?.brakeDelta ?? null,
    speedKmh: lap?.apexSpeedDelta == null ? null : lap.apexSpeedDelta * KMH_PER_MPS,
    throttle: lap?.fullThrottleDelta ?? null,
  };
}

/** Rough seconds lost by carrying too little speed through the corner, or null when the speed is right. */
function slowCornerCost(apexSpeed: number, speedKmh: number | null, cornerLength: number): number | null {
  if (speedKmh === null || speedKmh > -TOLERANCE_KMH) return null;
  return (cornerLength / 2) * (1 / Math.max(1, apexSpeed + speedKmh / KMH_PER_MPS) - 1 / apexSpeed);
}

/** Rough seconds each mistake costs, only for ranking the mistakes of one corner against each other. */
function mistakeCosts(target: CornerTarget, { brake, speedKmh, throttle }: CornerDeltas, lapLength: number): [HabitId, number][] {
  const apexSpeed = Math.max(1, target.apexSpeed);
  const perMeterAtApexSpeed = Math.max(0, 1 / apexSpeed - 1 / Math.max(apexSpeed, target.entrySpeed));
  const cornerLength = Math.abs(lapGap(target.brakeAt, target.fullThrottleAt, lapLength));
  const slowCost = slowCornerCost(apexSpeed, speedKmh, cornerLength);
  const costs: [HabitId, number][] = [];
  if (brake !== null && brake <= -TOLERANCE_M) costs.push(["brake-early", -brake * perMeterAtApexSpeed]);
  if (brake !== null && brake >= TOLERANCE_M) costs.push(["brake-late", slowCost ?? 0]);
  else if (slowCost !== null) costs.push(["over-slow", slowCost]);
  if (throttle !== null && throttle >= TOLERANCE_M) costs.push(["throttle-late", throttle * perMeterAtApexSpeed]);
  return costs;
}

function habitOf(target: CornerTarget, lap: LapCornerComparison | undefined, lapLength: number): HabitId | null {
  if (lap && lap.wheelsOut > 0) return "off-track";
  let habit: HabitId | null = null;
  let worst = -1;
  for (const [id, cost] of mistakeCosts(target, deltasOf(lap), lapLength)) {
    if (cost > worst) {
      habit = id;
      worst = cost;
    }
  }
  return habit;
}

function mistakeSize(id: HabitId, lap: LapCornerComparison): number {
  const { brake, speedKmh, throttle } = deltasOf(lap);
  if (id === "over-slow") return Math.abs(speedKmh ?? 0);
  return Math.abs((id === "throttle-late" ? throttle : brake) ?? 0);
}

function groupHabits(corners: readonly CornerAdvice[], laps: readonly (LapCornerComparison | undefined)[]): Habit[] {
  const lostIn = (corner: number) => Math.max(0, laps[corner]?.timeDelta ?? 0);
  const groups = new Map<HabitId, number[]>();
  for (const { corner, habit } of corners) if (habit) groups.set(habit, [...(groups.get(habit) ?? []), corner]);
  return [...groups]
    .map(([id, members]) => ({
      lost: members.reduce((sum, corner) => sum + lostIn(corner), 0),
      habit: {
        id,
        average: id === "off-track" ? members.length : members.reduce((sum, corner) => sum + mistakeSize(id, laps[corner]!), 0) / members.length,
        corners: members.sort((a, b) => lostIn(b) - lostIn(a)),
      },
    }))
    .sort((a, b) => b.lost - a.lost)
    .map(({ habit }) => habit);
}

/** The corners with the same habit as `corner`, or only itself when it has none. */
export const cornersSharingHabit = ({ habits }: CoachingModel, corner: number): readonly number[] =>
  habits.find(({ corners }) => corners.includes(corner))?.corners ?? [corner];

/**
 * What to change in each corner, and the habits behind it with the most costly first.
 * Without `lap` the model carries the targets only. A point the lap does not have drops its target too.
 */
export function buildCoachingModel(targets: readonly CornerTarget[], lap: readonly LapCornerComparison[] | null, lapLength: number): CoachingModel {
  const byIndex = new Map(lap?.map((corner) => [corner.index, corner]));
  const laps = targets.map((target) => byIndex.get(target.index));
  const point = (target: number, yours: number | null | undefined) => (lap && yours == null ? { target: null, yours: null } : { target, yours: yours ?? null });
  const corners = targets.map((target, corner): CornerAdvice => {
    const yours = laps[corner];
    return {
      corner,
      label: `T${target.index}`,
      habit: habitOf(target, yours, lapLength),
      brake: point(target.brakeAt, yours?.brakeAt),
      minSpeed: point(target.apexSpeed * KMH_PER_MPS, yours?.apexSpeed == null ? null : yours.apexSpeed * KMH_PER_MPS),
      apexDistance: target.apexAt,
      throttle: point(target.fullThrottleAt, yours?.fullThrottleAt),
    };
  });
  return { corners, habits: groupHabits(corners, laps) };
}
