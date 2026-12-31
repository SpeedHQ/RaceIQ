import type { Segment } from "./analysis-types";

export const ASSESSMENT_COLORS = { good: "text-(--severity-nominal)", warning: "text-(--severity-caution)", critical: "text-(--severity-critical)" } as const;
export const ASSESSMENT_BG = {
  good: "bg-(--severity-nominal)/10 border-(--severity-nominal)/20",
  warning: "bg-(--severity-caution)/10 border-(--severity-caution)/20",
  critical: "bg-(--severity-critical)/10 border-(--severity-critical)/20",
} as const;
export const SEVERITY_COLORS = { minor: "bg-app-text-dim", moderate: "bg-(--severity-caution)", major: "bg-(--severity-critical)" } as const;

/** Find a segment whose name matches any of the search strings. */
export function findSegment(segments: Segment[] | null | undefined, ...texts: string[]): Segment | null {
  if (!segments || segments.length === 0) return null;
  const combined = texts.join(" ").toLowerCase();
  for (const s of segments) {
    const sn = s.name.toLowerCase();
    if (combined.includes(sn) || sn.includes(combined)) return s;
  }
  const words = combined.split(/\s+/).filter((w) => w.length > 2);
  for (const s of segments) {
    const sn = s.name.toLowerCase();
    if (words.some((w) => sn.includes(w))) return s;
  }
  return null;
}
