import type { IRacingEvidenceStatus, IRacingIncidentCoverageReason, IRacingIncidentEvent, IRacingIncidentReport } from "@raceiq/shared/racing/sessions/iracing-incidents";

export interface IRacingIncidentLapInput { lapId: number; lapNumber: number; eligibleForCleanStreak: boolean }
export interface IRacingIncidentSample {
  kind: "sample"; lapId: number; rawOffset: number; nativeSessionUid: string; driverCarIdx: number;
  sessionTick: number | null; sessionTimeSec: number | null; incidentPoints: number | null; surface: number | null;
}
export type IRacingIncidentInput = IRacingIncidentSample | { kind: "break"; reason: "capture-gap" | "segment-boundary" | "decode-failure"; lapId?: number };
type IRacingIncidentEventEvidence = IRacingIncidentEvent & { seekReference: { nativeSessionUid: string; sessionTick: number | null; sessionTimeSec: number } };
interface IRacingIncidentEvidence extends Omit<IRacingIncidentReport, "sessionId" | "coverage" | "events"> {
  incidentStatus: IRacingEvidenceStatus; surfaceStatus: IRacingEvidenceStatus; reasons: IRacingIncidentCoverageReason[]; events: IRacingIncidentEventEvidence[];
}
interface LapState {
  countSamples: number; countPairs: number; countBroken: boolean; points: number;
  surfaceSamples: number; surfacePairs: number; surfaceBroken: boolean; spans: number; seconds: number;
  incomingLapId: number | null; firstEpoch: number | null; lastEpoch: number | null;
}
const timeValid = (value: number | null): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const countValid = (value: number | null): value is number => timeValid(value) && Number.isInteger(value);
const surfaceValid = (value: number | null): value is number => value === 0 || value === 1 || value === 2 || value === 3;
type TimedSample = IRacingIncidentSample & { sessionTimeSec: number };
const hasTime = (sample: IRacingIncidentSample): sample is TimedSample => timeValid(sample.sessionTimeSec);
type OffTrackEvent = Extract<IRacingIncidentEventEvidence, { kind: "off-track" }>;

function discontinuityReason(previous: TimedSample, sample: TimedSample): IRacingIncidentCoverageReason | null {
  if (previous.nativeSessionUid !== sample.nativeSessionUid || previous.driverCarIdx !== sample.driverCarIdx) return "segment-boundary";
  if (sample.sessionTimeSec < previous.sessionTimeSec) return "time-reset";
  if (sample.sessionTimeSec - previous.sessionTimeSec > 0.1 + 0.001) return "capture-gap";
  return null;
}

function isRepeatedSample(previous: TimedSample, sample: TimedSample): boolean {
  return sample.sessionTimeSec === previous.sessionTimeSec && sample.incidentPoints === previous.incidentPoints && sample.surface === previous.surface && sample.lapId === previous.lapId;
}

const seekReferenceOf = (sample: TimedSample) => ({ nativeSessionUid: sample.nativeSessionUid, sessionTick: sample.sessionTick, sessionTimeSec: sample.sessionTimeSec });

function evidenceStatus(samples: number, pairs: number, broken: boolean): IRacingEvidenceStatus {
  if (samples === 0) return "unavailable";
  return samples >= 2 && pairs > 0 && !broken ? "available" : "partial";
}

/** Whether incident evidence is continuous from the previous listed lap into this one. */
function continuesPriorLap(lap: IRacingIncidentLapInput, prior: IRacingIncidentLapInput | undefined, states: ReadonlyMap<number, LapState>): boolean {
  if (!prior || lap.lapNumber !== prior.lapNumber + 1) return false;
  const state = states.get(lap.lapId)!;
  return state.incomingLapId === prior.lapId && state.firstEpoch === states.get(prior.lapId)!.lastEpoch;
}

function longestCleanLapStreak(laps: readonly IRacingIncidentLapInput[], summaries: IRacingIncidentEvidence["laps"], states: ReadonlyMap<number, LapState>): number | null {
  let longest: number | null = null;
  let streak = 0;
  for (let index = 0; index < laps.length; index++) {
    const lap = laps[index], summary = summaries[index];
    if (!lap.eligibleForCleanStreak || summary.incidentStatus !== "available") {
      streak = 0;
      continue;
    }
    if (summary.observedIncidentPoints !== 0) streak = 0;
    else streak = continuesPriorLap(lap, laps[index - 1], states) ? streak + 1 : 1;
    longest = Math.max(longest ?? 0, streak);
  }
  return longest;
}

/** Reduce only owned observations, in capture order; breaks never invent missing evidence. */
export async function reduceIRacingIncidents(laps: readonly IRacingIncidentLapInput[], input: Iterable<IRacingIncidentInput> | AsyncIterable<IRacingIncidentInput>): Promise<IRacingIncidentEvidence> {
  const states = new Map<number, LapState>(laps.map(lap => [lap.lapId, { countSamples: 0, countPairs: 0, countBroken: false, points: 0, surfaceSamples: 0, surfacePairs: 0, surfaceBroken: false, spans: 0, seconds: 0, incomingLapId: null, firstEpoch: null, lastEpoch: null }]));
  const lapNumbers = new Map(laps.map(lap => [lap.lapId, lap.lapNumber]));
  const reasons = new Set<IRacingIncidentCoverageReason>();
  const events: IRacingIncidentEventEvidence[] = [];
  let previous: TimedSample | null = null;
  let counter: TimedSample | null = null;
  let location: IRacingIncidentSample | null = null;
  let span: OffTrackEvent | null = null;
  let epoch = 0;
  let interrupted = false;
  let pendingBreakLapId: number | null = null;
  const closeSpan = (endObserved: boolean) => { if (span) span.endObserved = endObserved; span = null; };
  const breakBoth = (reason: IRacingIncidentCoverageReason, lapId?: number) => {
    reasons.add(reason); epoch++;
    if (lapId === undefined || lapId === previous?.lapId) pendingBreakLapId ??= previous?.lapId ?? null;
    if (lapId !== undefined) { const state = states.get(lapId); if (state) { state.countBroken = true; state.surfaceBroken = true; } }
    closeSpan(false); previous = null; counter = null; location = null;
  };
  const recordIncidentPoints = (sample: TimedSample, state: LapState) => {
    if (!countValid(sample.incidentPoints)) {
      reasons.add("missing-evidence"); state.countBroken = true; counter = null; epoch++;
      return;
    }
    state.countSamples++;
    if (state.firstEpoch === null) {
      state.firstEpoch = epoch;
      state.incomingLapId = counter?.lapId ?? null;
    }
    if (counter && sample.incidentPoints < counter.incidentPoints!) {
      reasons.add("counter-reset"); state.countBroken = true; epoch++;
    } else if (counter) {
      state.countPairs++;
      const points = sample.incidentPoints - counter.incidentPoints!;
      state.points += points;
      if (points > 0) events.push({ kind: "incident-points", id: `incident-points:${sample.lapId}:${sample.rawOffset}`, lapId: sample.lapId, lapNumber: lapNumbers.get(sample.lapId)!, sessionTimeSec: sample.sessionTimeSec, previousSessionTimeSec: counter.sessionTimeSec, points, replay: null, seekReference: seekReferenceOf(sample) });
    }
    state.lastEpoch = epoch;
    counter = sample;
  };
  const recordSurface = (sample: TimedSample, state: LapState) => {
    if (!surfaceValid(sample.surface)) {
      reasons.add("missing-evidence"); state.surfaceBroken = true; closeSpan(false); location = null;
      return;
    }
    state.surfaceSamples++;
    const contiguous = location !== null && location.lapId === sample.lapId;
    if (contiguous) state.surfacePairs++;
    if (sample.surface !== 0) closeSpan(contiguous);
    else if (span) {
      const elapsed = sample.sessionTimeSec - span.endSessionTimeSec;
      span.endSessionTimeSec = sample.sessionTimeSec; span.observedSeconds += elapsed; state.seconds += elapsed;
    } else {
      span = { kind: "off-track", id: `off-track:${sample.lapId}:${sample.rawOffset}`, lapId: sample.lapId, lapNumber: lapNumbers.get(sample.lapId)!, sessionTimeSec: sample.sessionTimeSec, endSessionTimeSec: sample.sessionTimeSec, observedSeconds: 0, startObserved: contiguous && location!.surface !== 0, endObserved: false, replay: null, seekReference: seekReferenceOf(sample) };
      state.spans++; events.push(span);
    }
    location = sample;
  };
  for await (const sample of input) {
    if (sample.kind === "break") { breakBoth(sample.reason, sample.lapId); continue; }
    const state = states.get(sample.lapId);
    if (!state) { breakBoth("capture-gap"); continue; }
    if (!hasTime(sample)) { breakBoth("missing-evidence", sample.lapId); continue; }
    if (previous) {
      const reason = discontinuityReason(previous, sample);
      if (reason) breakBoth(reason, previous.lapId === sample.lapId ? sample.lapId : undefined);
      else if (isRepeatedSample(previous, sample)) continue;
    }
    if (pendingBreakLapId !== null) {
      interrupted = true;
      if (pendingBreakLapId === sample.lapId) { state.countBroken = true; state.surfaceBroken = true; }
      pendingBreakLapId = null;
    }
    if (previous && previous.lapId !== sample.lapId) closeSpan(false);
    recordIncidentPoints(sample, state);
    recordSurface(sample, state);
    previous = sample;
  }
  closeSpan(false);
  const summaries = laps.map(lap => {
    const state = states.get(lap.lapId)!;
    return { lapId: lap.lapId, lapNumber: lap.lapNumber,
      incidentStatus: evidenceStatus(state.countSamples, state.countPairs, state.countBroken),
      surfaceStatus: evidenceStatus(state.surfaceSamples, state.surfacePairs, state.surfaceBroken),
      observedIncidentPoints: state.countPairs > 0 ? state.points : null,
      offTrackSpans: state.surfaceSamples > 0 ? state.spans : null,
      observedOffTrackSeconds: state.surfacePairs > 0 ? state.seconds : null };
  });
  const aggregate = (key: "incidentStatus" | "surfaceStatus"): IRacingEvidenceStatus => {
    if (summaries.every(lap => lap[key] === "unavailable")) return "unavailable";
    return !interrupted && summaries.every(lap => lap[key] === "available") ? "available" : "partial";
  };
  const sum = (key: "observedIncidentPoints" | "offTrackSpans" | "observedOffTrackSeconds") => summaries.some(lap => lap[key] !== null) ? summaries.reduce((total, lap) => total + (lap[key] ?? 0), 0) : null;
  return { incidentStatus: aggregate("incidentStatus"), surfaceStatus: aggregate("surfaceStatus"), reasons: [...reasons], observedIncidentPoints: sum("observedIncidentPoints"), offTrackSpans: sum("offTrackSpans"), observedOffTrackSeconds: sum("observedOffTrackSeconds"), longestCleanLapStreak: longestCleanLapStreak(laps, summaries, states), laps: summaries, events };
}
