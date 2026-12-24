import type { WindowStats } from "../spectate-analytics";

export type CoachFindingKind =
  | "brake-later" | "brake-earlier"
  | "apex-faster" | "apex-slower"
  | "throttle-sooner" | "throttle-later"
  | "coast-less" | "coast-more";
/** What the faster lap did differently; `amount` is positive, in metres, m/s, or seconds by kind. */
export interface CoachFinding { kind: CoachFindingKind; amount: number }
export interface CoachVerdict {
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

/** Compares one section of two laps and lists how the faster lap drove it. */
export function coachVerdict(a: WindowStats | undefined, b: WindowStats | undefined): CoachVerdict {
  const timeA = a?.time ?? null, timeB = b?.time ?? null;
  if (!a || !b || timeA === null || timeB === null) return { faster: null, gap: null, findings: [] };
  const difference = Math.round((timeA - timeB) * 1000) / 1000;
  if (difference === 0) return { faster: null, gap: 0, findings: [] };
  const [fast, slow] = difference < 0 ? [a, b] : [b, a];
  const ranked: { finding: CoachFinding; helped: boolean; size: number }[] = [];
  const add = (delta: number | null, minimum: number, positive: CoachFindingKind, negative: CoachFindingKind) => {
    if (delta !== null && Math.abs(delta) >= minimum) ranked.push({ finding: { kind: delta > 0 ? positive : negative, amount: Math.abs(delta) }, helped: delta > 0, size: Math.abs(delta) / minimum });
  };
  add(fast.braking && slow.braking ? fast.braking.point - slow.braking.point : null, MIN_BRAKE_POINT_M, "brake-later", "brake-earlier");
  add(fast.apex && slow.apex ? fast.apex.speed - slow.apex.speed : null, MIN_APEX_SPEED_MS, "apex-faster", "apex-slower");
  const pickupFast = fast.throttle?.pickup ?? null, pickupSlow = slow.throttle?.pickup ?? null;
  add(pickupFast !== null && pickupSlow !== null ? pickupSlow - pickupFast : null, MIN_SECONDS, "throttle-sooner", "throttle-later");
  add(fast.coasting && slow.coasting ? slow.coasting.time - fast.coasting.time : null, MIN_SECONDS, "coast-less", "coast-more");
  ranked.sort((x, y) => Number(y.helped) - Number(x.helped) || y.size - x.size);
  return { faster: difference < 0 ? "a" : "b", gap: Math.abs(difference), findings: ranked.map(({ finding }) => finding) };
}
