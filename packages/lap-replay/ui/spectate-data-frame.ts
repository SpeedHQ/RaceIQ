import { semanticValues, type SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { ReplaySession, SpectateReading } from "@raceiq/lap-replay-contracts";

type ReplayLap = ReplaySession["a"];

/**
 * The recorded sample behind a cursor reading. The data panel and the car layout both derive their
 * values and estimated slip angles from this one sample, so they cannot disagree.
 */
export function cursorSample(lap: ReplayLap, reading: SpectateReading | null) {
  let lo = 0, hi = lap.samples.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (lap.samples[mid]!.time <= (reading?.time ?? -Infinity)) lo = mid + 1;
    else hi = mid;
  }
  const sample = lap.samples[lo - 1];
  const envelope = reading && reading.time <= lap.duration && Object.keys(reading.values).length > 0 ? reading.frame ?? sample?.frame : undefined;
  return { index: lo, sampleTime: sample?.time, envelope };
}

export function envelopeFrame(envelope: NonNullable<ReturnType<typeof cursorSample>["envelope"]>, source: SemanticAnalysisFrame["source"]): SemanticAnalysisFrame {
  return {
    values: semanticValues(envelope.values),
    states: Object.fromEntries(envelope.values.map((entry) => [entry.semanticId, entry.state])),
    freshness: Object.fromEntries(envelope.values.map((entry) => [entry.semanticId, entry.freshness])),
    units: Object.fromEntries(envelope.values.map((entry) => [entry.semanticId, entry.unit])),
    source: source ?? null,
    observedAt: envelope.observedAt,
    observedAtMs: envelope.observedAt.milliseconds,
    ...(envelope.lmu ? { lmu: envelope.lmu } : {}),
  };
}
