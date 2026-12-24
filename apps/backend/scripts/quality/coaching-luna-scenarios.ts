export const COACHING_SURFACES = ["laps", "experiments"] as const;
export const OPEN_COACHING_PROMPTS = ["where can i improve?", "how to go faster?"] as const;

export interface SegmentTimingCase {
  surface: (typeof COACHING_SURFACES)[number];
  target: "lap10" | "lap13" | "lap14" | "branch" | "solo";
  /** Omitted when the lap number comes from the parsed fixture. */
  number?: number;
  corner: string;
  reference: number | null;
  status: string;
  rank: string;
  gap: number | null;
}

export const SEGMENT_TIMING_CASES: readonly SegmentTimingCase[] = [
  { surface: "laps", target: "lap10", number: 10, corner: "Surtees", reference: 13, status: "quicker", rank: "slower", gap: 5.457 },
  { surface: "experiments", target: "branch", number: 10, corner: "Surtees", reference: 12, status: "quicker", rank: "slower", gap: 3.97 },
  { surface: "experiments", target: "branch", number: 10, corner: "Clark Curve", reference: 11, status: "quicker", rank: "slower", gap: 3.25 },
  { surface: "experiments", target: "branch", number: 12, corner: "Surtees", reference: null, status: "no-quicker-corner", rank: "joint-fastest", gap: null },
  { surface: "laps", target: "lap13", number: 13, corner: "Surtees", reference: null, status: "no-quicker-corner", rank: "fastest", gap: null },
  { surface: "laps", target: "lap14", number: 14, corner: "Surtees", reference: null, status: "timing-unavailable", rank: "unranked", gap: null },
  { surface: "laps", target: "solo", corner: "Surtees", reference: null, status: "no-comparable-lap", rank: "unranked", gap: null },
];

export const CORNER_COACHING_SCENARIOS = ["matched brake", "switched target line", "single lap", "missing positions line", "coast agreement", "coast conflict", "coast alone", "missing positions brake"] as const;

export const COACHING_SCENARIO_COUNT =
  COACHING_SURFACES.length * OPEN_COACHING_PROMPTS.length
  + SEGMENT_TIMING_CASES.length
  + 1 // compare: third-lap support preserves pair
  + COACHING_SURFACES.length * CORNER_COACHING_SCENARIOS.length
  + 1; // experiments: confirmed drill
