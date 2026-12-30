import type { WindowStats } from "../spectate-analytics";

export type CoachFindingKind =
  | "brake-later" | "brake-earlier"
  | "apex-faster" | "apex-slower"
  | "throttle-sooner" | "throttle-later"
  | "coast-less" | "coast-more";
/** What the faster lap did differently; `amount` is positive, in metres, m/s, or seconds by kind. */
interface CoachFinding { kind: CoachFindingKind; amount: number }
interface CoachVerdict {
  /** Null when either lap has no section time, or both match to the millisecond. */
  faster: "a" | "b" | null;
  /** Seconds the faster lap gained in the section. */
  gap: number | null;
  /** Differences that explain the gain come first, then the ones that cost time; larger multiples of the noise threshold lead each group. */
  findings: CoachFinding[];
}

// Differences below these are within recording noise and would read as advice the data does not support.
const MIN_BRAKE_POINT_M = 3;
const MIN_APEX_SPEED_MS = 0.5;
const MIN_SECONDS = 0.05;

const difference = (x: number | null | undefined, y: number | null | undefined) => x == null || y == null ? null : x - y;

function rankedFindings(fast: WindowStats, slow: WindowStats): CoachFinding[] {
  const ranked: { finding: CoachFinding; helped: boolean; size: number }[] = [];
  const add = (delta: number | null, minimum: number, positive: CoachFindingKind, negative: CoachFindingKind) => {
    if (delta !== null && Math.abs(delta) >= minimum) ranked.push({ finding: { kind: delta > 0 ? positive : negative, amount: Math.abs(delta) }, helped: delta > 0, size: Math.abs(delta) / minimum });
  };
  add(difference(fast.braking?.point, slow.braking?.point), MIN_BRAKE_POINT_M, "brake-later", "brake-earlier");
  add(difference(fast.apex?.speed, slow.apex?.speed), MIN_APEX_SPEED_MS, "apex-faster", "apex-slower");
  add(difference(slow.throttle?.pickup, fast.throttle?.pickup), MIN_SECONDS, "throttle-sooner", "throttle-later");
  add(difference(slow.coasting?.time, fast.coasting?.time), MIN_SECONDS, "coast-less", "coast-more");
  ranked.sort((x, y) => Number(y.helped) - Number(x.helped) || y.size - x.size);
  return ranked.map(({ finding }) => finding);
}

/** Compares one section of two laps and lists how the faster lap drove it. */
export function coachVerdict(a: WindowStats | undefined, b: WindowStats | undefined): CoachVerdict {
  if (a?.time == null || b?.time == null) return { faster: null, gap: null, findings: [] };
  const gap = Math.round((a.time - b.time) * 1000) / 1000;
  if (gap === 0) return { faster: null, gap: 0, findings: [] };
  return gap < 0
    ? { faster: "a", gap: -gap, findings: rankedFindings(a, b) }
    : { faster: "b", gap, findings: rankedFindings(b, a) };
}
