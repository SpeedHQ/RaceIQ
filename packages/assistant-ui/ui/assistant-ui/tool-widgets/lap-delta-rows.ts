import type { ToolWidgetResult } from "@raceiq/shared/integrations/ai/tool-widgets";

type LapDeltaWidget = Extract<ToolWidgetResult, { tool: "compare_laps" | "get_compare_analysis" | "get_segment_gaps" }>;

export interface LapDelta {
  /** Lap numbers, or null when they are unknown or do not tell the two laps apart. */
  subjectLap: number | null;
  referenceLap: number | null;
  /** Subject minus reference in seconds; null when the tool measured no whole-lap delta. */
  total: number | null;
  practice: boolean;
  /** Track order. Seconds are subject minus reference; null means not measured. */
  rows: { name: string; seconds: number | null }[];
  /** Index of the largest absolute measured delta, or null when nothing differs. */
  biggest: number | null;
}

function biggestSwing(rows: LapDelta["rows"]): number | null {
  let biggest: number | null = null;
  let largest = 0;
  for (const [index, { seconds }] of rows.entries()) {
    const size = Math.abs(seconds ?? 0);
    if (size > largest) {
      largest = size;
      biggest = index;
    }
  }
  return biggest;
}

function unrankedDelta({ tool, data }: LapDeltaWidget): Omit<LapDelta, "biggest"> {
  switch (tool) {
    case "compare_laps": {
      const sameNumber = data.lapA.lapNumber === data.lapB.lapNumber;
      return {
        subjectLap: sameNumber ? null : data.lapA.lapNumber,
        referenceLap: sameNumber ? null : data.lapB.lapNumber,
        total: data.timeDeltaSec,
        practice: false,
        rows: data.corners.map(({ label, deltaSeconds, timeA, timeB }) => ({ name: label, seconds: timeA === 0 && timeB === 0 ? null : deltaSeconds })),
      };
    }
    case "get_compare_analysis":
      return {
        subjectLap: null,
        referenceLap: null,
        total: null,
        practice: false,
        rows: data.analysis.segments.map(({ name, deltaSeconds }) => ({ name, seconds: deltaSeconds ?? null })),
      };
    case "get_segment_gaps":
      return {
        subjectLap: data.targetLap,
        referenceLap: data.referenceLap,
        total: null,
        practice: data.practiceComparison,
        rows: data.segments.map(({ name, targetMinusReferenceSeconds }) => ({ name, seconds: targetMinusReferenceSeconds })),
      };
  }
}

export function lapDelta(widget: LapDeltaWidget): LapDelta {
  const delta = unrankedDelta(widget);
  return { ...delta, biggest: biggestSwing(delta.rows) };
}
