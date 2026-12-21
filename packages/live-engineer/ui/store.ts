import type { LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { create } from "zustand";
import { LAP_TIME_LEAD_SEGMENT, isRaceEngineerDamageSegment, isRaceEngineerFlagSegment, type LiveEngineerDeliveryStatusV3, type LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
type Outbound = LiveEngineerDeliveryStatusV3;
const MAX_OUTBOUND = 64;
const appended = (outbound: Outbound[], message: Outbound): Outbound[] => [...outbound, message].slice(-MAX_OUTBOUND);
type ScheduledVoiceLine = LiveEngineerVoiceLineMessageV3 & { playbackDeadlineMs: number; chained?: boolean };
const failed = (deliveryId: string, reason: "superseded" | "expired"): Outbound => ({ type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId, status: "failed", reason });
interface LiveEngineerState { voiceCurrent: ScheduledVoiceLine | null; voiceQueue: ScheduledVoiceLine[]; playback: "idle" | "playing" | "failed"; outbound: Outbound[]; testLineRequest: { id: number; volume: number } | null; requestTestLine: (volume: number) => void; greetingRequest: { id: number; language: LiveEngineerCalloutLanguage } | null; requestGreeting: (language: LiveEngineerCalloutLanguage) => void; receiveVoiceLine: (line: LiveEngineerVoiceLineMessageV3, currentSessionTimeMs?: number) => void; finishVoiceLine: (deliveryId: string) => void; enqueueControl: (message: Outbound) => void; takeOutbound: () => Outbound | undefined; requeueOutbound: (message: Outbound) => void; resetVoice: () => void; setPlayback: (playback: LiveEngineerState["playback"]) => void; }
export const useLiveEngineerStore = create<LiveEngineerState>((set, get) => ({ voiceCurrent: null, voiceQueue: [], playback: "idle", outbound: [], testLineRequest: null, greetingRequest: null,
 requestTestLine: (volume) => set((state) => ({ testLineRequest: { id: (state.testLineRequest?.id ?? 0) + 1, volume } })),
 requestGreeting: (language) => set((state) => ({ greetingRequest: { id: (state.greetingRequest?.id ?? 0) + 1, language } })),
 receiveVoiceLine: (line, now = (line.issuedSessionTimeMs ?? line.createdSessionTimeMs) + (line.sentAtUnixMs === undefined ? 0 : Math.max(0, Date.now() - line.sentAtUnixMs))) => set((state) => {
  if (state.voiceCurrent?.deliveryId === line.deliveryId || state.voiceQueue.some((queued) => queued.deliveryId === line.deliveryId)) return state;
  if (line.expiresSessionTimeMs <= now) return { ...state, outbound: appended(state.outbound, failed(line.deliveryId, "expired")) };
  const scheduled = { ...line, playbackDeadlineMs: performance.now() + (line.expiresSessionTimeMs - now) };
  const current = state.voiceCurrent;
  if (!current) return { ...state, voiceCurrent: scheduled };
  if (line.family === "spotter") return { ...state, voiceCurrent: scheduled, outbound: appended(state.outbound, { type: "live-engineer-delivery-status", protocolVersion: 3, deliveryId: current.deliveryId, status: "preempted", reason: "superseded" }) };
  const holdable = line.family === "race-engineer" && line.segmentIds.some((id) => id === LAP_TIME_LEAD_SEGMENT || isRaceEngineerFlagSegment(id) || isRaceEngineerDamageSegment(id));
  if (holdable) {
    let queue = state.voiceQueue;
    let outbound = state.outbound;
    if (line.segmentIds.some(isRaceEngineerDamageSegment)) {
      // Never drop a damage callout; drop queued non-damage lines that would delay it.
      for (const pending of queue) if (!pending.segmentIds.some(isRaceEngineerDamageSegment)) outbound = appended(outbound, failed(pending.deliveryId, "superseded"));
      queue = queue.filter((pending) => pending.segmentIds.some(isRaceEngineerDamageSegment));
      return { ...state, voiceQueue: [...queue, scheduled], outbound };
    }
    // A flag change or lap time while another line plays is still news to the driver; hold only the latest one so it follows straight after.
    const last = queue[queue.length - 1];
    if (last && !last.segmentIds.some(isRaceEngineerDamageSegment)) return { ...state, voiceQueue: [...queue.slice(0, -1), scheduled], outbound: appended(outbound, failed(last.deliveryId, "superseded")) };
    return { ...state, voiceQueue: [...queue, scheduled] };
  }
  return { ...state, outbound: appended(state.outbound, failed(line.deliveryId, "superseded")) };
 }),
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
