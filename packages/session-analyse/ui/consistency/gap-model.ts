import { computeLapLoss, type CornerZone, type LapLoss } from "@raceiq/analysis-core/racing/laps/corner-loss";
import { selectEvaluationLaps } from "@raceiq/analysis-core/racing/laps/review-selection";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { UNRECORDED_S } from "../time-loss/loss-parts";
import { sameRoute } from "../time-loss/use-lap-loss";
import { buildTrace, type SessionTrace, type SessionTraces } from "./session-traces";

export type Against = "best" | "theoretical";

export interface LapGap {
  trace: SessionTrace;
  loss: LapLoss;
}

export interface SessionGaps {
  reference: SessionTrace;
  /** Every lap that can be chosen, in driving order. */
  laps: LapGap[];
  /** The laps of `laps` that make up the average. */
  averaged: LapGap[];
  /** Lap that set the reference in each corner. */
  setBy: SessionTrace[];
}

const THEORETICAL_ID = -1;
const AVERAGE_ID = -2;
/** Same cut-off as the laps behind the personal racing line. */
const SLOW_LAP = 1.07;

/** Valid laps on the route of `focusLap`: pace laps fastest first, then out laps and pit laps. */
export function consistencyLaps(laps: readonly LapMeta[], focusLap: LapMeta): { valid: LapMeta[]; paceIds: ReadonlySet<number> } {
  const comparable = laps.filter((lap) => lap.isValid && lap.lapTime > 0 && sameRoute(lap, focusLap));
  const { chosenIds: paceIds } = selectEvaluationLaps(comparable, comparable.length);
  return { paceIds, valid: comparable.toSorted((a, b) => Number(paceIds.has(b.id)) - Number(paceIds.has(a.id)) || a.lapTime - b.lapTime) };
}

/** Laps that count towards the average and the theoretical best. */
export const countedLaps = ({ laps }: SessionTraces, paceIds: ReadonlySet<number>) =>
  laps.filter((lap) => paceIds.has(lap.lapId) && lap.lapTime <= laps[0]!.lapTime * SLOW_LAP);

function lossBetween(traces: SessionTraces, lap: SessionTrace, reference: SessionTrace, zones: readonly CornerZone[]): LapLoss {
  return computeLapLoss({ distanceMeters: traces.distanceMeters, stepMeters: traces.stepMeters, laps: [lap, reference] }, lap.lapId, reference.lapId, zones)!;
}

const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;

interface Section { startIdx: number; endIdx: number; lap: SessionTrace }

/** One lap made of the given sections. Running channels go on from the section before, because each lap has its own fuel and wear. */
function joinSections(sections: readonly Section[], lapTime: number, length: number): SessionTrace {
  const gear = new Uint8Array(length);
  for (const { startIdx, endIdx, lap } of sections) gear.set(lap.gear.subarray(startIdx, endIdx + 1), startIdx);
  return buildTrace({ lapId: THEORETICAL_ID, lapNumber: 0, lapTime, gear }, (of, running) => {
    const joined = new Float32Array(length);
    let reached: number | null = null;
    for (const { startIdx, endIdx, lap } of sections) {
      const values = of(lap);
      if (!values) return null;
      const start = values[startIdx]!;
      const shift: number = running && reached != null && Number.isFinite(start) ? reached - start : 0;
      for (let i = startIdx; i <= endIdx; i++) joined[i] = values[i]! + shift;
      if (Number.isFinite(values[endIdx])) reached = values[endIdx]! + shift;
    }
    return joined;
  });
}

/** The fastest section of any counted lap in every corner. A lap with unrecorded time looks too fast, so it sets none. */
function theoreticalBest(traces: SessionTraces, counted: readonly SessionTrace[], zones: readonly CornerZone[]) {
  const best = traces.laps[0]!;
  const candidates = counted.map((lap) => ({ lap, loss: lossBetween(traces, lap, best, zones) })).filter(({ loss }) => Math.abs(loss.unrecordedS) < UNRECORDED_S);
  const fastest = candidates[0]!.loss.corners.map((_, corner) => candidates.reduce((lead, candidate) => (candidate.loss.corners[corner]!.lossS < lead.loss.corners[corner]!.lossS ? candidate : lead)));
  const saved = fastest.reduce((sum, { loss }, corner) => sum + loss.corners[corner]!.lossS, 0);
  const sections = fastest.map(({ lap, loss }, corner) => ({ lap, startIdx: loss.corners[corner]!.startIdx, endIdx: loss.corners[corner]!.endIdx }));
  return { reference: joinSections(sections, best.lapTime + saved, best.speedMps.length), setBy: sections.map(({ lap }) => lap) };
}

export function sessionGaps({ traces, counted, zones, against }: { traces: SessionTraces; counted: readonly SessionTrace[]; zones: readonly CornerZone[]; against: Against }): SessionGaps {
  const best = traces.laps[0]!;
  const { reference, setBy } = against === "theoretical" ? theoreticalBest(traces, counted, zones) : { reference: best, setBy: zones.map(() => best) };
  const laps = traces.laps
    .filter((lap) => lap !== reference)
    .toSorted((a, b) => a.lapNumber - b.lapNumber)
    .map((trace): LapGap => ({ trace, loss: lossBetween(traces, trace, reference, zones) }));
  return { reference, setBy, laps, averaged: laps.filter(({ trace }) => counted.includes(trace)) };
}

/** Where the laps start braking on average, counted back from the averaged lap's slowest point. */
function averageBraking(laps: readonly LapGap[], corner: number, apexIdx: number, stepMeters: number): number | null {
  const starts = laps.flatMap(({ loss }) => {
    const { apexIdx: ownApex, lap } = loss.corners[corner]!;
    return lap.brakeBeforeApexM == null ? [] : [ownApex * stepMeters - lap.brakeBeforeApexM];
  });
  return starts.length ? apexIdx * stepMeters - mean(starts) : null;
}

/** The average of the laps, compared with the same reference. */
export function averageGap(traces: SessionTraces, { reference, averaged }: SessionGaps, zones: readonly CornerZone[]): LapGap {
  if (averaged.length === 1) return averaged[0]!;
  const length = reference.speedMps.length;
  const trace = buildTrace({ lapId: AVERAGE_ID, lapNumber: 0, lapTime: mean(averaged.map((lap) => lap.trace.lapTime)), gear: averaged[0]!.trace.gear }, (of) => {
    const sums = new Float64Array(length);
    for (const lap of averaged) {
      const values = of(lap.trace);
      if (!values) return null;
      for (let i = 0; i < length; i++) sums[i]! += values[i]!;
    }
    return Float32Array.from(sums, (sum) => sum / averaged.length);
  });
  const loss = lossBetween(traces, trace, reference, zones);
  const corners = loss.corners.map((corner, i) => ({
    ...corner,
    lap: {
      ...corner.lap,
      minSpeedMps: mean(averaged.map((lap) => lap.loss.corners[i]!.lap.minSpeedMps)),
      brakeBeforeApexM: averageBraking(averaged, i, corner.apexIdx, traces.stepMeters),
    },
  }));
  return { trace, loss: { ...loss, corners } };
}
