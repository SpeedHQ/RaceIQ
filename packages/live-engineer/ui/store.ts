import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { create } from "zustand";
import { LAP_TIME_LEAD_SEGMENT, experimentVoiceSessionId, isRaceEngineerExperimentSegment, isRaceEngineerDamageSegment, isRaceEngineerFlagSegment, isRaceEngineerHazardSegment, type LiveEngineerDeliveryStatusV3, type LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
type Outbound = LiveEngineerDeliveryStatusV3;
const MAX_OUTBOUND = 64;
const appended = (outbound: Outbound[], message: Outbound): Outbound[] => [...outbound, message].slice(-MAX_OUTBOUND);
type ScheduledVoiceLine = LiveEngineerVoiceLineMessageV3 & { playbackDeadlineMs: number; chained?: boolean };
const failed = (deliveryId: string, reason: "superseded" | "expired"): Outbound => ({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId, status: "failed", reason });
interface LiveEngineerState { voiceCurrent: ScheduledVoiceLine | null; voiceQueue: ScheduledVoiceLine[]; playback: "idle" | "playing" | "failed"; testLinePlaying: boolean; setTestLine: (playing: boolean) => void; outbound: Outbound[]; testLineRequest: { id: number; volume: number } | null; requestTestLine: (volume: number) => void; greetingRequest: { id: number; language: LiveEngineerCalloutLanguage } | null; requestGreeting: (language: LiveEngineerCalloutLanguage) => void; receiveVoiceLine: (line: LiveEngineerVoiceLineMessageV3, currentSessionTimeMs?: number) => void; noteExperimentRun: (run: ExperimentRunView | null) => void; finishVoiceLine: (deliveryId: string) => void; enqueueControl: (message: Outbound) => void; takeOutbound: () => Outbound | undefined; requeueOutbound: (message: Outbound) => void; resetVoice: () => void; setPlayback: (playback: LiveEngineerState["playback"]) => void; }
type VoiceLine = LiveEngineerVoiceLineMessageV3;
const hasDamageSegment = (line: VoiceLine): boolean => line.segmentIds.some(isRaceEngineerDamageSegment);
const isHazardLine = (line: VoiceLine): boolean => line.segmentIds.some(isRaceEngineerHazardSegment);
const isFlagLine = (line: VoiceLine): boolean => line.segmentIds.some(isRaceEngineerFlagSegment);
const isLapTimeLine = (line: VoiceLine): boolean => line.segmentIds.includes(LAP_TIME_LEAD_SEGMENT);
/** A newer flag says nothing about a waiting lap time, and the other way round, so each replaces only its own kind. */
const replacesLine = (line: VoiceLine, pending: VoiceLine): boolean =>
  !hasDamageSegment(pending) && !isHazardLine(pending) && (isFlagLine(line) || !isFlagLine(pending)) && (isLapTimeLine(line) || !isLapTimeLine(pending));
const holdableSegment = (id: string): boolean => id === LAP_TIME_LEAD_SEGMENT || isRaceEngineerFlagSegment(id) || isRaceEngineerDamageSegment(id);
const isExperimentLine = (line: VoiceLine): boolean => line.segmentIds.some(isRaceEngineerExperimentSegment);
const isHoldableLine = (line: VoiceLine): boolean => line.family === "race-engineer" && line.segmentIds.some(holdableSegment);

function voiceLineNow(line: VoiceLine, explicit?: number): number {
  if (explicit !== undefined) return explicit;
  const sentDelta = line.sentAtUnixMs === undefined ? 0 : Math.max(0, Date.now() - line.sentAtUnixMs);
  return (line.issuedSessionTimeMs ?? line.createdSessionTimeMs) + sentDelta;
}

function holdDamageLine(state: LiveEngineerState, scheduled: ScheduledVoiceLine): Partial<LiveEngineerState> {
  const dropped = state.voiceQueue.filter((pending) => !hasDamageSegment(pending));
  const queue = state.voiceQueue.filter(hasDamageSegment);
  const outbound = dropped.reduce((acc, pending) => appended(acc, failed(pending.deliveryId, "superseded")), state.outbound);
  return { ...state, voiceQueue: [...queue, scheduled], outbound };
}

function holdHazardLine(state: LiveEngineerState, scheduled: ScheduledVoiceLine): Partial<LiveEngineerState> {
  const outdated = state.voiceQueue.filter(isHazardLine);
  return {
    ...state,
    voiceQueue: [scheduled, ...state.voiceQueue.filter((pending) => !isHazardLine(pending))],
    outbound: outdated.reduce((acc, pending) => appended(acc, failed(pending.deliveryId, "superseded")), state.outbound),
  };
}

function holdVoiceLine(state: LiveEngineerState, scheduled: ScheduledVoiceLine, line: VoiceLine): Partial<LiveEngineerState> {
  if (hasDamageSegment(line)) return holdDamageLine(state, scheduled);
  const outdated = state.voiceQueue.filter((pending) => replacesLine(line, pending));
  return {
    ...state,
    voiceQueue: [...state.voiceQueue.filter((pending) => !outdated.includes(pending)), scheduled],
    outbound: outdated.reduce((acc, pending) => appended(acc, failed(pending.deliveryId, "superseded")), state.outbound),
  };
}

function updateVoiceLine(state: LiveEngineerState, line: VoiceLine, now: number): Partial<LiveEngineerState> {
  if (state.voiceCurrent?.deliveryId === line.deliveryId || state.voiceQueue.some((queued) => queued.deliveryId === line.deliveryId)) return state;
  if (line.expiresSessionTimeMs <= now) return { ...state, outbound: appended(state.outbound, failed(line.deliveryId, "expired")) };
  const scheduled = { ...line, playbackDeadlineMs: performance.now() + (line.expiresSessionTimeMs - now) };
  const current = state.voiceCurrent;
  if (!current) return { ...state, voiceCurrent: scheduled };
  if (isExperimentLine(line)) return holdExperimentLine(state, scheduled);
  if (isExperimentLine(current)) return yieldExperimentLine(state, current, scheduled);
  return contendBesideExperimentLines(state, current, scheduled, line);
}

/** Experiment lines wait at the back of the queue, and only a newer one of the same run replaces them. */
function holdExperimentLine(state: LiveEngineerState, scheduled: ScheduledVoiceLine): Partial<LiveEngineerState> {
  const outdated = state.voiceQueue.filter((pending) => isExperimentLine(pending) && pending.sessionId === scheduled.sessionId);
  return {
    voiceQueue: [...state.voiceQueue.filter((pending) => !outdated.includes(pending)), scheduled],
    outbound: outdated.reduce((acc, pending) => appended(acc, failed(pending.deliveryId, "superseded")), state.outbound),
  };
}

/** Every other line outranks an experiment line: spotter and hazards cut in and it is said again afterwards, the rest go next. */
function yieldExperimentLine(state: LiveEngineerState, current: ScheduledVoiceLine, scheduled: ScheduledVoiceLine): Partial<LiveEngineerState> {
  if (scheduled.family === "spotter" || isHazardLine(scheduled)) return { voiceCurrent: scheduled, voiceQueue: [...state.voiceQueue, current] };
  return {
    voiceQueue: [...state.voiceQueue.filter((pending) => !isExperimentLine(pending)), scheduled, ...state.voiceQueue.filter(isExperimentLine)],
  };
}

function contendBesideExperimentLines(state: LiveEngineerState, current: ScheduledVoiceLine, scheduled: ScheduledVoiceLine, line: VoiceLine): Partial<LiveEngineerState> {
  const experiments = state.voiceQueue.filter(isExperimentLine);
  const others = { ...state, voiceQueue: state.voiceQueue.filter((pending) => !isExperimentLine(pending)) };
  const next = contendForVoice(others, current, scheduled, line);
  return { ...next, voiceQueue: [...(next.voiceQueue ?? others.voiceQueue), ...experiments] };
}

function dropStaleExperimentLines(state: LiveEngineerState, run: ExperimentRunView): Partial<LiveEngineerState> {
  const sessionId = experimentVoiceSessionId(run.id);
  const stale = state.voiceQueue.filter((pending) => isExperimentLine(pending) && pending.sessionId === sessionId && (run.state === "ended" || pending.timelineEpoch < run.revision));
  if (!stale.length) return state;
  return {
    voiceQueue: state.voiceQueue.filter((pending) => !stale.includes(pending)),
    outbound: stale.reduce((acc, pending) => appended(acc, failed(pending.deliveryId, "superseded")), state.outbound),
  };
}

function contendForVoice(state: LiveEngineerState, current: ScheduledVoiceLine, scheduled: ScheduledVoiceLine, line: VoiceLine): Partial<LiveEngineerState> {
  const hazard = isHazardLine(line);
  if (hazard && (current.family === "spotter" || isHazardLine(current))) return holdHazardLine(state, scheduled);
  if (hazard || line.family === "spotter") {
    return {
      ...state,
      voiceCurrent: scheduled,
      outbound: appended(state.outbound, { type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId: current.deliveryId, status: "preempted", reason: "superseded" }),
    };
  }
  if (isHoldableLine(line)) return holdVoiceLine(state, scheduled, line);
  return { ...state, outbound: appended(state.outbound, failed(line.deliveryId, "superseded")) };
}

export const useLiveEngineerStore = create<LiveEngineerState>((set, get) => ({ voiceCurrent: null, voiceQueue: [], playback: "idle", testLinePlaying: false, setTestLine: (testLinePlaying) => set({ testLinePlaying }), outbound: [], testLineRequest: null, greetingRequest: null,
 requestTestLine: (volume) => set((state) => ({ testLineRequest: { id: (state.testLineRequest?.id ?? 0) + 1, volume } })),
 requestGreeting: (language) => set((state) => ({ greetingRequest: { id: (state.greetingRequest?.id ?? 0) + 1, language } })),
 receiveVoiceLine: (line, currentSessionTimeMs) => set((state) => updateVoiceLine(state, line, voiceLineNow(line, currentSessionTimeMs))),
 noteExperimentRun: (run) => { if (run) set((state) => dropStaleExperimentLines(state, run)); },
 finishVoiceLine: (deliveryId) => set((state) => {
  if (state.voiceCurrent?.deliveryId !== deliveryId) return state;
  const now = performance.now();
  let outbound = state.outbound;
  const ready: ScheduledVoiceLine[] = [];
  for (const queued of state.voiceQueue) {
    if (now < queued.playbackDeadlineMs) ready.push(queued);
    else outbound = appended(outbound, failed(queued.deliveryId, "expired"));
  }
  const [next, ...remaining] = ready;
  if (next) return { ...state, voiceCurrent: { ...next, chained: true }, voiceQueue: remaining, playback: "idle", outbound };
  return { ...state, voiceCurrent: null, voiceQueue: [], playback: "idle", outbound };
 }),
 enqueueControl: (message) => set((state) => ({ outbound: appended(state.outbound, message) })), takeOutbound: () => { const next = get().outbound[0]; if (next) set((s) => ({ outbound: s.outbound.slice(1) })); return next; }, requeueOutbound: (message) => set((s) => ({ outbound: [message, ...s.outbound].slice(0, MAX_OUTBOUND) })), resetVoice: () => set({ voiceCurrent: null, voiceQueue: [], playback: "idle", outbound: [] }), setPlayback: (playback) => set({ playback }) }));
