import type { TelemetryPacket } from '@raceiq/shared/telemetry/types';
import type { AllWheelStates } from '../physics/vehicle';
import type { AccelReference } from '../time-loss';
import type { OrderedInsight } from './types';

export interface InsightAccumulator {
  observe(index: number, seconds: number, previousSeconds: number, wheelState?: AllWheelStates): void;
  finish(ref?: AccelReference): OrderedInsight[];
}

/** Standalone exports select only their own detector family. */
export function runSelectedInsightScan(
  telemetry: readonly TelemetryPacket[],
  state: InsightAccumulator,
  options?: { durations?: readonly number[]; wheelStates?: readonly AllWheelStates[]; ref?: AccelReference },
): OrderedInsight[] {
  const dt = options?.durations;
  const states = options?.wheelStates;
  let previous = 0;
  for (let i = 0; i < telemetry.length; i++) {
    const delta = i + 1 < telemetry.length ? (telemetry[i + 1].TimestampMS - telemetry[i].TimestampMS) / 1000 : 0;
    const seconds = dt ? (dt[i] ?? 0) : Number.isFinite(delta) && delta > 0 && delta <= 0.1 ? delta : 0;
    state.observe(i, seconds, dt ? (dt[i - 1] ?? 0) : previous, states?.[i]);
    previous = seconds;
  }
  return state.finish(options?.ref);
}
