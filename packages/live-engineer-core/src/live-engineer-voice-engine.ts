import { type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import { subscribe, type PipelineEvent } from "@raceiq/event-pipeline";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { RaceEventBatchV1, RaceEventV1 } from "./race-events/contracts";
import { extractLiveEngineerSemanticInput, type LiveEngineerLapStateInput, type LiveEngineerPaceInput } from "./live-engineer-semantic-input";
import {
  createLiveEngineerVoiceLine as createVoiceLine,
  type LiveEngineerCalloutMessageV3,
  type LiveEngineerDeliveryStatusV3,
  type LiveEngineerQueueSnapshotV1,
  type LiveEngineerVoiceLineMessageV3,
  type OpponentPaceCalloutMessageV3,
  type SpotterCalloutMessageV3,
  type RaceEngineerCalloutMessageV3,
  isRaceEngineerFlagSegment,
  isRaceEngineerHazardSegment,
  RACE_ENGINEER_FLAGS_CLEARED_SEGMENT,
} from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { OpponentPaceTracker, type OpponentLapFactV1, type PlayerLapForPaceV1 } from "./opponent-pace-tracker";
import { PassTracker } from "./pass-tracker";
import { LiveEngineerRuntime, type LiveEngineerRuntimeCandidate } from "./live-engineer-runtime";
import { composeRadioMessage, renderOpponentPace, renderSpotter, renderRaceEngineerEvent, type LiveEngineerRenderedSpeech } from "./live-engineer-renderer";
import { strategyEventPriority, strategyEventToRaceEvent, type StrategyEventInput } from "./race-engineer/strategy-events";
import { policyFor, strategyRule, type CalloutPriority, type CalloutRule, type PolicySpotterCallout, type RaceEnginePolicy, type SpotterTiming } from "./race-engineer/policy";
import { CAUTION_SEMANTIC_IDS, isCautionStatus, isPitStatus } from "./race-events/status";

export type LiveEngineerVoiceLineOptions =
  | { mode: "automatic" }
  | { mode: "exact-response"; requestId: string };

export interface LiveEngineerVoiceEngineOptions {
  emit: (message: LiveEngineerCalloutMessageV3 | LiveEngineerVoiceLineMessageV3) => void;
  allowUnsupportedGame?: boolean;
  isEnabled?: () => boolean;
  flagCalloutsEnabled?: () => boolean;
  spotterTiming?: Partial<SpotterTiming>;
  policyFactory?: typeof policyFor;
  calloutLanguage?: () => LiveEngineerCalloutLanguage;
  onCandidate?: (candidate: LiveEngineerRuntimeCandidate, frame: LiveResolvedSemanticFrame) => void;
  onDecision?: (candidate: LiveEngineerRuntimeCandidate, reason: string, frame: LiveResolvedSemanticFrame) => void;
  onNoRule?: (event: RaceEventV1, frame: LiveResolvedSemanticFrame) => void;
  onSelected?: (candidate: LiveEngineerRuntimeCandidate, frame: LiveResolvedSemanticFrame) => void;
  onSpotterEvent?: (event: unknown, frame: LiveResolvedSemanticFrame) => void;
  onQueueChange?: (snapshot: LiveEngineerQueueSnapshotV1) => void;
}


const PACE_LOSS_RESET_FRAMES = 90;
const FLAGS_CLEARED_SEGMENT = RACE_ENGINEER_FLAGS_CLEARED_SEGMENT;
const FLAG_FOLLOW_UP_MS = 8_000;
const REDUNDANT_FLAG_FOLLOW_UPS: Readonly<Record<string, true>> = {
  [`race-engineer.green-flag>${FLAGS_CLEARED_SEGMENT}`]: true,
  [`${FLAGS_CLEARED_SEGMENT}>race-engineer.green-flag`]: true,
};
const SEEN_STRATEGY_EVENT_LIMIT = 256;
const MAX_MERGED_CALLOUTS = 3;

interface VoiceBatch {
  callouts: LiveEngineerCalloutMessageV3[];
  renders: LiveEngineerRenderedSpeech[];
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const finitePositive = (value: unknown): value is number => finite(value) && value > 0;
const observedMs = (timestamp: LiveResolvedSemanticFrame["observedAt"]): number => "milliseconds" in timestamp ? timestamp.milliseconds : Number(timestamp.nanoseconds / 1_000_000n);

export function createLiveEngineerVoiceLine(
  callout: LiveEngineerCalloutMessageV3,
  segmentIds: readonly string[],
  text: string,
  options: LiveEngineerVoiceLineOptions,
): LiveEngineerVoiceLineMessageV3 {
  return createVoiceLine(callout, segmentIds, text, options);
}

function pipelineEventToStrategyInput(event: PipelineEvent): StrategyEventInput {
  const payload = event.payload as StrategyEventInput;
  const id = Number(event.id);
  return { ...payload, id: Number.isInteger(id) ? id : payload.id };
}

const cautionActive = (values: ReadonlyMap<string, { state: string; value?: unknown }>): boolean =>
  CAUTION_SEMANTIC_IDS.some((id) => {
    const resolved = values.get(id);
    return resolved?.state === "ok" && isCautionStatus(id, resolved.value);
  });

export class LiveEngineerVoiceEngine {
  readonly triggerDiagnostics: RaceEventV1[] = [];
  private readonly options: LiveEngineerVoiceEngineOptions;
  private readonly emitMessage: LiveEngineerVoiceEngineOptions["emit"];
  private readonly tracker = new OpponentPaceTracker();
  private readonly runtime = new LiveEngineerRuntime({
    maxQueue: 3,
    now: () => this.runtimeClockMs,
    onChange: () => this.publishQueueSnapshot(),
    revalidate: (candidate) => candidate.actionKey !== "opponent-pace-status" ||
      (this.paceAvailable && candidate.sourceSequence > this.lastPaceLossSequence && this.currentContextEligible()),
  });
  private runtimeClockMs = 0;
  private publishQueueSnapshot(): void {
    if (!this.options.onQueueChange) return;
    this.options.onQueueChange({
      sessionTimeMs: this.runtimeClockMs,
      pending: this.runtime.pending.map((c) => ({
        candidateId: c.candidateId,
        actionKey: c.actionKey,
        cooldownGroup: c.cooldownGroup,
        priority: c.priority,
        sourceSequence: c.sourceSequence,
        createdSessionTimeMs: c.createdSessionTimeMs,
        expiresSessionTimeMs: c.expiresSessionTimeMs,
      })),
      recentDecisions: this.runtime.diagnostics.slice(-20).map((d) => ({ candidateId: d.candidateId, reason: d.reason, decidedSessionTimeMs: d.decidedSessionTimeMs })),
    });
  }
  private readonly diagnostics = new Map<string, LiveEngineerDeliveryStatusV3["status"]>();
  private readonly triggerEvents = new Map<string, RaceEventV1>();
  private latest: LiveResolvedSemanticFrame | null = null;
  private latestBatch: RaceEventBatchV1 | null = null;
  private detachPipeline: (() => void) | null = null;
  private readonly seenStrategyEventIds = new Set<number>();
  private slots = new Map<string, number>();
  private slotIds: readonly string[] | null = null;
  private paceLossFrames = 0;
  private streamKey = "";
  private timelineEpoch = 0;
  private armed = false;
  private previousPlayerLap = 0;
  private playerLapInvalid = false;
  private readonly previousCompetitorLaps = new Map<string, number>();
  private paceAvailable = false;
  private lastPaceLossSequence = -1;
  private pendingLapVoice: { callout: RaceEngineerCalloutMessageV3; rendered: LiveEngineerRenderedSpeech; lapNumber: number } | null = null;
  private policy: RaceEnginePolicy | null = null;
  private readonly passes = new PassTracker();
  private pendingSpotter: readonly PolicySpotterCallout[] = [];
  private lastFlagSegment: string | undefined;
  private lastFlagSpokenMs: number | undefined;
  private lastSpokenSubject: string | null = null;
  private get language(): LiveEngineerCalloutLanguage {
    return this.options.calloutLanguage?.() ?? "en";
  }

  constructor(options: LiveEngineerVoiceEngineOptions) {
    this.options = options;
    this.emitMessage = (message) => options.emit(message.type === "live-engineer-voice-line" ? { ...message, issuedSessionTimeMs: this.runtimeClockMs } : message);
  }

  attachEventPipeline(): void {
    this.detachEventPipeline();
    const unsubscribeBatches = subscribe({ source: "race-events", type: "batch" }, (event) => {
      if (this.options.isEnabled && !this.options.isEnabled()) return;
      this.consume(event.payload as RaceEventBatchV1);
    });
    const unsubscribeStrategy = subscribe({ source: "race-strategy", durable: true }, (event) => {
      if (this.options.isEnabled && !this.options.isEnabled()) return;
      this.consumeStrategyEvents([pipelineEventToStrategyInput(event)]);
    });
    this.detachPipeline = () => { unsubscribeBatches(); unsubscribeStrategy(); };
  }

  detachEventPipeline(): void {
    this.detachPipeline?.();
    this.detachPipeline = null;
  }

  consumeStrategyEvents(events: readonly StrategyEventInput[]): void {
    const frame = this.latest;
    if (!frame) return;
    const anchor = { sessionId: String(frame.sessionId ?? ""), timelineEpoch: this.timelineEpoch, sourceSequence: frame.sequence, sessionTimeMs: this.runtimeClockMs };
    const triggers: { event: RaceEventV1; priority: CalloutPriority; rule: CalloutRule }[] = [];
    for (const event of events) {
      if (this.seenStrategyEventIds.has(event.id)) continue;
      const trigger = strategyEventToRaceEvent(event, anchor);
      if (!trigger) continue;
      this.seenStrategyEventIds.add(event.id);
      if (this.seenStrategyEventIds.size > SEEN_STRATEGY_EVENT_LIMIT) this.seenStrategyEventIds.delete(this.seenStrategyEventIds.values().next().value!);
      const priority = strategyEventPriority(event.severity);
      triggers.push({ event: trigger, priority, rule: strategyRule(trigger.eventKey, priority) });
    }
    if (!triggers.length) return;
    this.triggerDiagnostics.push(...triggers.map((trigger) => trigger.event));
    if (this.triggerDiagnostics.length > 64) this.triggerDiagnostics.splice(0, this.triggerDiagnostics.length - 64);
    for (const { event, rule, priority } of triggers) this.submitCandidate(event, rule, priority, frame);
    if (this.policy && this.latestBatch) {
      const batch = { ...this.latestBatch, sessionTimeMs: this.runtimeClockMs, events: [] };
      for (const { event, rule, priority } of this.policy.settledPositionGain(batch, (radiusM) => this.carsCloseAhead(frame, radiusM), () => this.passes.take(batch.sessionTimeMs))) this.submitCandidate(event, rule, priority, frame);
    }
    this.emitSelected(this.runtime.selectReady(this.runtimeClockMs, MAX_MERGED_CALLOUTS), frame);
  }

  private submitBatch(batch: RaceEventBatchV1, frame: LiveResolvedSemanticFrame): void {
    this.latestBatch = batch;
    this.passes.feed(this.freshReader(frame), batch.sessionTimeMs);
    const decision = this.policy!.evaluate(batch, (radiusM) => this.carsCloseAhead(frame, radiusM), () => this.passes.take(batch.sessionTimeMs));
    for (const event of decision.noRule) this.options.onNoRule?.(event, frame);
    const muteFlags = this.options.flagCalloutsEnabled?.() === false;
    for (const { event, rule, priority } of decision.submissions) {
      if (muteFlags && event.eventKey === "flag-change") continue;
      this.submitCandidate(event, rule, priority, frame);
    }
    this.pendingSpotter = decision.spotter;
    this.emitSelected(this.runtime.selectReady(this.runtimeClockMs, MAX_MERGED_CALLOUTS), frame);
  }

  private freshReader(frame: LiveResolvedSemanticFrame): (id: string) => unknown {
    return (id) => {
      const index = this.slots.get(id);
      const value = index === undefined ? undefined : frame.values[index];
      return value?.state === "ok" && value.freshness === "fresh" ? value.value : undefined;
    };
  }

  private carsCloseAhead(frame: LiveResolvedSemanticFrame, radiusM: number): number {
    const read = this.freshReader(frame);
    const positions = read("race.competitor.position");
    const xs = read("motion.competitor.position-x");
    const zs = read("motion.competitor.position-z");
    if (!Array.isArray(positions) || !Array.isArray(xs) || !Array.isArray(zs)) return 0;
    const cars = read("race.competitor.car-index");
    const player = read("identity.player-car-index");
    const row = Array.isArray(cars) ? cars.indexOf(player) : typeof player === "number" ? player : -1;
    const own = positions[row];
    const x = xs[row];
    const z = zs[row];
    if (typeof own !== "number" || typeof x !== "number" || typeof z !== "number") return 0;
    let count = 0;
    for (let index = 0; index < positions.length; index += 1) {
      const position = positions[index];
      const cx = xs[index];
      const cz = zs[index];
      if (index !== row && typeof position === "number" && position < own && typeof cx === "number" && typeof cz === "number" && Math.hypot(cx - x, cz - z) <= radiusM) count += 1;
    }
    return count;
  }

  private submitCandidate(event: RaceEventV1, rule: CalloutRule, priority: CalloutPriority, frame: LiveResolvedSemanticFrame): void {
      const candidate: LiveEngineerRuntimeCandidate = {
        candidateId: event.eventId, actionKey: event.eventKey, cooldownGroup: rule.cooldown === "none" ? event.eventId : `race-engineer:${event.family}:${event.eventKey}:${JSON.stringify(event.payload)}`, sourceFactIds: [...event.evidenceSemanticIds], policyVersion: "race-engineer-v3",
        renderParameters: { triggerFamily: event.family, eventKey: event.eventKey, payload: event.payload, source: event.source },
        sessionId: event.sessionId, timelineEpoch: event.timelineEpoch, sourceSequence: event.sourceSequence, priority, createdSessionTimeMs: event.sessionTimeMs, expiresSessionTimeMs: event.sessionTimeMs + rule.expiresMs,
      };
      const submission = this.runtime.submit(candidate);
      this.options.onCandidate?.(candidate, frame);
      this.options.onDecision?.(candidate, submission.reason, frame);
      if (submission.reason === "selected") {
        this.triggerEvents.set(event.eventId, event);
        while (this.triggerEvents.size > 64) this.triggerEvents.delete(this.triggerEvents.keys().next().value!);
      }
  }

  private emitSelected(selected: readonly LiveEngineerRuntimeCandidate[], frame: LiveResolvedSemanticFrame): void {
    if (!selected.length) {
      this.flushPendingLapVoice();
      return;
    }
    const batch: VoiceBatch = { callouts: [], renders: [] };
    for (const candidate of selected) {
      this.options.onSelected?.(candidate, frame);
      const parameters = candidate.renderParameters;
      if ("relation" in parameters) {
        this.collectPaceCandidate(candidate, frame, batch);
        continue;
      }
      const event = this.triggerEvents.get(candidate.candidateId);
      this.triggerEvents.delete(candidate.candidateId);
      const decisionId = event ? `${event.eventId}/race-engineer-v3` : "";
      const flagFollowUp = event?.eventKey === "flag-change" && this.lastFlagSpokenMs !== undefined && event.sessionTimeMs - this.lastFlagSpokenMs <= FLAG_FOLLOW_UP_MS;
      const rendered = event ? renderRaceEngineerEvent(event, { voiceMode: "automatic", seed: decisionId, contextFree: event.subjectId === undefined || event.subjectId !== this.lastSpokenSubject, language: this.language, flagFollowUp }) : null;
      const flagSegment = rendered?.segmentIds.find(isRaceEngineerFlagSegment);
      // Green and clear mean the same thing to the driver, whether the session start or the flag status said it first.
      const redundantFlag = flagSegment !== undefined && Object.hasOwn(REDUNDANT_FLAG_FOLLOW_UPS, `${this.lastFlagSegment}>${flagSegment}`);
      if (flagSegment !== undefined) this.lastFlagSegment = flagSegment;
      if (!event || !rendered || redundantFlag) {
        this.takePendingLapVoice(batch);
        continue;
      }
      if (flagSegment !== undefined) this.lastFlagSpokenMs = event.sessionTimeMs;
      const callout: RaceEngineerCalloutMessageV3 = { type: "live-engineer-callout", protocolVersion: 3, decisionId, candidateId: event.eventId, family: "race-engineer", sessionId: event.sessionId, timelineEpoch: event.timelineEpoch, sourceSequence: event.sourceSequence, priority: candidate.priority, createdSessionTimeMs: candidate.createdSessionTimeMs, expiresSessionTimeMs: candidate.expiresSessionTimeMs, render: { renderingVersion: "race-engineer-v1", text: rendered.text, textKey: event.eventKey, parameters } };
      this.takePendingLapVoice(batch);
      if (rendered.segmentIds.length) this.lastSpokenSubject = event.subjectId ?? `${event.family}:${event.eventKey}`;
      this.emitMessage(callout);
      if (event.eventKey === "lap-completed" && this.armed) {
        this.pendingLapVoice = { callout, rendered, lapNumber: Number(event.payload.lap ?? event.payload.lapNumber) };
      } else if (rendered.segmentIds.length) {
        batch.callouts.push(callout);
        batch.renders.push(rendered);
      }
    }
    this.emitSelectedBatch(batch);
  }

  consume(input: LiveResolvedSemanticFrame | RaceEventBatchV1): void {
    this.pendingSpotter = [];
    this.consumeInput(input);
    const frame = "events" in input ? input.semanticFrame : null;
    if (frame && this.pendingSpotter.length) this.emitSpotterCallouts(this.pendingSpotter, frame);
    this.pendingSpotter = [];
  }

  private syncStream(frame: LiveResolvedSemanticFrame, batch: RaceEventBatchV1 | undefined): void {
    const key = `${frame.simulator}/${frame.sessionId ?? "none"}/${frame.streamId}`;
    const targetEpoch = batch?.timelineEpoch ?? (key === this.streamKey ? this.timelineEpoch : this.timelineEpoch + 1);
    if (key === this.streamKey && targetEpoch === this.timelineEpoch) return;
    this.reset();
    this.streamKey = key;
    this.timelineEpoch = targetEpoch;
    this.tracker.reset(this.timelineEpoch);
    this.runtime.reset(String(frame.sessionId ?? ""), this.timelineEpoch);
    this.policy = (this.options.policyFactory ?? policyFor)(frame.simulator, this.options.spotterTiming);
  }

  private recordDiagnostics(batch: RaceEventBatchV1): void {
    this.triggerDiagnostics.push(...batch.events);
    if (this.triggerDiagnostics.length > 64) this.triggerDiagnostics.splice(0, this.triggerDiagnostics.length - 64);
  }

  private trackPaceAvailability(frame: LiveResolvedSemanticFrame): void {
    if (this.paceAvailable) {
      this.paceLossFrames = 0;
      return;
    }
    this.lastPaceLossSequence = frame.sequence;
    this.paceLossFrames += 1;
    const sourceLost = frame.opponentSource != null && frame.opponentSource.state !== "available";
    if (!sourceLost && this.paceLossFrames < PACE_LOSS_RESET_FRAMES) return;
    this.tracker.reset(this.timelineEpoch);
    this.previousCompetitorLaps.clear();
  }

  private completedEligibleLap(lapState: LiveEngineerLapStateInput, caution: boolean): number | null {
    if (!this.armed) {
      this.armed = true;
      this.previousPlayerLap = lapState.lapNumber;
      this.playerLapInvalid = !lapState.currentLapValid;
      return null;
    }
    if (lapState.lapNumber === this.previousPlayerLap) {
      this.playerLapInvalid ||= !lapState.currentLapValid;
      return null;
    }
    const completedLap = this.previousPlayerLap;
    const eligible = lapState.lapNumber > completedLap && !this.playerLapInvalid && !lapState.inPit && !caution;
    this.previousPlayerLap = lapState.lapNumber;
    this.playerLapInvalid = !lapState.currentLapValid;
    return eligible ? completedLap : null;
  }

  private consumeInput(input: LiveResolvedSemanticFrame | RaceEventBatchV1): void {
    const batch = "events" in input ? input as RaceEventBatchV1 : undefined;
    const frame = batch ? batch.semanticFrame : input as LiveResolvedSemanticFrame;
    if (!frame) return;
    this.syncStream(frame, batch);
    if (batch) this.recordDiagnostics(batch);
    this.runtimeClockMs = observedMs(frame.observedAt);
    const semanticInput = extractLiveEngineerSemanticInput(frame);
    const values = semanticInput.values;
    this.syncSlots(frame.ids);
    this.latest = frame;
    this.paceAvailable = semanticInput.pace !== null;
    this.trackPaceAvailability(frame);
    const batchSelection = !!batch;
    if (batch) this.submitBatch(batch, frame);
    const caution = cautionActive(values);
    if (semanticInput.pace) this.addOpponentFacts(semanticInput.pace, frame);
    const lapState = semanticInput.lapState;
    if (!lapState) return;
    const completedLap = this.completedEligibleLap(lapState, caution);
    if (completedLap === null || !semanticInput.pace) return;
    this.submitPaceCandidate(frame, semanticInput.pace, lapState, completedLap, batchSelection);
  }

  private submitPaceCandidate(frame: LiveResolvedSemanticFrame, pace: LiveEngineerPaceInput, lapState: LiveEngineerLapStateInput, completedLap: number, batchSelection: boolean): void {
    const player: PlayerLapForPaceV1 = { sessionId: String(frame.sessionId ?? ""), timelineEpoch: this.timelineEpoch, lapNumber: completedLap, lapTimeMs: Math.round(lapState.lastLapTimeSeconds * 1000), classId: pace.playerCarClassId, sessionType: pace.sessionType, completedSessionTimeMs: observedMs(frame.observedAt), sourceSequence: frame.sequence, inPit: false, caution: false };
    const candidate = this.tracker.createCandidate(player);
    if (!candidate) return;
    const runtimeCandidate: LiveEngineerRuntimeCandidate = {
      candidateId: candidate.candidateId, actionKey: "opponent-pace-status", cooldownGroup: "opponent-pace", sourceFactIds: [candidate.benchmarkFactId], policyVersion: "opponent-pace-v1", renderParameters: { relation: candidate.relation, scope: frame.simulator === "f1-2025" || player.classId === "overall" ? "overall" : "class", playerLapNumber: player.lapNumber, playerLapTimeMs: player.lapTimeMs, benchmarkLapTimeMs: candidate.benchmarkLapTimeMs, deltaMs: candidate.deltaMs, benchmarkKind: candidate.relation !== "fastest-in-class" && pace.sessionType.toLowerCase() === "race" ? "recent-race-pace" : "session-best" }, sessionId: player.sessionId, timelineEpoch: player.timelineEpoch, sourceSequence: player.sourceSequence, priority: candidate.priority, createdSessionTimeMs: observedMs(frame.observedAt), expiresSessionTimeMs: observedMs(frame.observedAt) + 12_000,
    };
    const submission = this.runtime.submit(runtimeCandidate);
    this.options.onCandidate?.(runtimeCandidate, frame);
    this.options.onDecision?.(runtimeCandidate, submission.reason, frame);
    if (batchSelection) return;
    this.emitSelected(this.runtime.selectReady(observedMs(frame.observedAt), MAX_MERGED_CALLOUTS), frame);
  
  }

  handle(message: LiveEngineerDeliveryStatusV3): void {
    const previous = this.diagnostics.get(message.deliveryId);
    if (previous && ["completed", "failed", "muted", "preempted", "unsupported"].includes(previous)) return;
    this.diagnostics.delete(message.deliveryId);
    this.diagnostics.set(message.deliveryId, message.status);
    while (this.diagnostics.size > 64) this.diagnostics.delete(this.diagnostics.keys().next().value!);
  }


  reset(): void {
    this.tracker.reset(this.timelineEpoch);
    this.diagnostics.clear();
    this.triggerEvents.clear();
    this.triggerDiagnostics.length = 0;
    this.latest = null;
    this.latestBatch = null;
    this.slots.clear();
    this.slotIds = null;
    this.paceLossFrames = 0;
    this.lastFlagSegment = undefined;
    this.lastFlagSpokenMs = undefined;
    this.armed = false;
    this.previousPlayerLap = 0;
    this.playerLapInvalid = false;
    this.previousCompetitorLaps.clear();
    this.paceAvailable = false;
    this.lastPaceLossSequence = -1;
    this.pendingLapVoice = null;
    this.policy?.reset();
    this.passes.reset();
    this.pendingSpotter = [];
    this.lastSpokenSubject = null;
  }
  private addOpponentFacts(pace: LiveEngineerPaceInput, frame: LiveResolvedSemanticFrame): void {
    const {
      playerCarIndex, competitorCarIndexes: indexes, competitorDriverIds: ids,
      competitorDriverNames: names, competitorClassIds: classes, competitorClassNames: classNames,
      competitorLaps: laps, competitorPitStatuses: pits, competitorTrackLocations: locations,
      competitorLastLapTimes: times, competitorLastLapValidity: valids, competitorConnected: connected,
    } = pace;
    const iracing = frame.simulator === "iracing";
    const f1 = frame.simulator === "f1-2025";
    for (let i = 0; i < indexes.length; i += 1) {
      const index = indexes[i];
      const lap = laps[i];
      const time = times[i];
      const inPit = isPitStatus(pits[i]);
      const valid = iracing ? locations![i] === "track" : valids![i] === true && (f1 || (connected![i] === true && locations![i] === "track"));
      if (index === playerCarIndex || !finitePositive(lap) || !finitePositive(time) || !valid || inPit) continue;
      const participantId = String(ids[i]);
      const gameId = frame.simulator;
      const fact: OpponentLapFactV1 = { factId: `${gameId}/${frame.sessionId ?? "none"}/${frame.streamId}/${index}/${lap}`, gameId, sessionId: String(frame.sessionId ?? ""), timelineEpoch: this.timelineEpoch, participantId, participantName: String(names[i]), classId: String(classes[i]), className: String(classNames[i]), lapNumber: lap, lapTimeMs: Math.round(time * 1000), valid: true, inPit: false, completedSessionTimeMs: observedMs(frame.observedAt), sourceSequence: frame.sequence, sourceQuality: iracing ? "conservative-inference" : "native-validity" };
      const previous = this.previousCompetitorLaps.get(participantId);
      this.previousCompetitorLaps.set(participantId, lap);
      if (previous !== undefined && lap <= previous) continue;
      this.tracker.addFact(fact);
    }
  }
  private syncSlots(ids: readonly string[]): void {
    const cached = this.slotIds;
    if (cached === ids) return;
    let same = cached !== null && cached.length === ids.length;
    for (let index = 0; same && index < ids.length; index += 1) same = cached![index] === ids[index];
    this.slotIds = ids;
    if (same) return;
    this.slots.clear();
    for (let index = 0; index < ids.length; index += 1) this.slots.set(ids[index]!, index);
  }

  private emitSpotterCallouts(spoken: readonly PolicySpotterCallout[], frame: LiveResolvedSemanticFrame): void {
    const batch: VoiceBatch = { callouts: [], renders: [] };
    for (const { event, priority, expiresMs } of spoken) {
      this.options.onSpotterEvent?.(event, frame);
      const candidateId = `${frame.sessionId ?? "none"}/${this.timelineEpoch}/${event.sourceSequence}/${event.state}/${event.opponentIds.join(",")}`;
      const rendered = renderSpotter(event.state, { language: this.language });
      const callout: SpotterCalloutMessageV3 = { type: "live-engineer-callout", protocolVersion: 3, decisionId: `${candidateId}/spotter-v1`, candidateId, family: "spotter", sessionId: String(frame.sessionId ?? ""), timelineEpoch: this.timelineEpoch, sourceSequence: event.sourceSequence, priority, createdSessionTimeMs: event.sessionTimeMs, expiresSessionTimeMs: event.sessionTimeMs + expiresMs, render: { renderingVersion: "spotter-v1", textKey: rendered.textKey as SpotterCalloutMessageV3["render"]["textKey"], parameters: { state: event.state, overlapCount: event.opponentIds.length } } };
      this.emitMessage(callout);
      batch.callouts.push(callout);
      batch.renders.push(rendered);
      this.lastSpokenSubject = `spotter:${event.state}`;
    }
    this.emitBatch(batch);
  }

  private takePendingLapVoice(batch: VoiceBatch): void {
    if (!this.pendingLapVoice) return;
    batch.callouts.push(this.pendingLapVoice.callout);
    batch.renders.push(this.pendingLapVoice.rendered);
    this.pendingLapVoice = null;
  }

  private emitSelectedBatch(batch: VoiceBatch): void {
    const hazard: VoiceBatch = { callouts: [], renders: [] };
    const rest: VoiceBatch = { callouts: [], renders: [] };
    batch.renders.forEach((rendered, index) => {
      const target = rendered.segmentIds.some(isRaceEngineerHazardSegment) ? hazard : rest;
      target.callouts.push(batch.callouts[index]!);
      target.renders.push(rendered);
    });
    this.emitBatch(hazard);
    this.emitBatch(rest);
  }

  private emitBatch(batch: VoiceBatch): void {
    const first = batch.callouts[0];
    if (!first) return;
    const composed = composeRadioMessage(batch.renders, first.decisionId, first.family === "spotter" ? "plain" : "spoken", { language: this.language });
    if (!composed.segmentIds.length || !composed.text.length) return;
    const expiresSessionTimeMs = Math.min(...batch.callouts.map((callout) => callout.expiresSessionTimeMs));
    const lineCallout = expiresSessionTimeMs === first.expiresSessionTimeMs ? first : { ...first, expiresSessionTimeMs } as LiveEngineerCalloutMessageV3;
    this.emitMessage(createLiveEngineerVoiceLine(lineCallout, composed.segmentIds, composed.text, { mode: "automatic" }));
  }

  private collectPaceCandidate(candidate: LiveEngineerRuntimeCandidate, frame: LiveResolvedSemanticFrame, batch: VoiceBatch): void {
    const parameters = candidate.renderParameters;
    if (!("relation" in parameters)) return;
    const chainedLap = this.pendingLapVoice?.lapNumber === parameters.playerLapNumber
      && this.pendingLapVoice.callout.sessionId === candidate.sessionId
      && this.pendingLapVoice.callout.timelineEpoch === candidate.timelineEpoch
      ? this.pendingLapVoice
      : null;
    const decisionId = `${candidate.candidateId}/opponent-pace-v1`;
    const rendered = renderOpponentPace(parameters, { continuation: chainedLap !== null, seed: decisionId, language: this.language });
    const callout: OpponentPaceCalloutMessageV3 = { type: "live-engineer-callout", protocolVersion: 3, decisionId: `${candidate.candidateId}/opponent-pace-v1`, candidateId: candidate.candidateId, family: "opponent-pace", sessionId: candidate.sessionId, timelineEpoch: candidate.timelineEpoch, sourceSequence: candidate.sourceSequence, priority: candidate.priority, createdSessionTimeMs: observedMs(frame.observedAt), expiresSessionTimeMs: observedMs(frame.observedAt) + 12_000, render: { renderingVersion: "opponent-pace-v1", textKey: rendered.textKey as OpponentPaceCalloutMessageV3["render"]["textKey"], parameters } };
    this.takePendingLapVoice(batch);
    this.emitMessage(callout);
    batch.callouts.push(callout);
    batch.renders.push(rendered);
    this.lastSpokenSubject = "opponent-pace";
  }

  private flushPendingLapVoice(): void {
    if (!this.pendingLapVoice) return;
    const pending = this.pendingLapVoice;
    this.pendingLapVoice = null;
    this.emitMessage(createLiveEngineerVoiceLine(pending.callout, pending.rendered.segmentIds, pending.rendered.text, { mode: "automatic" }));
  }

  private currentContextEligible(): boolean {
    if (!this.latest || !this.paceAvailable) return false;
    const values = this.latest.values;
    const ids = ["race.pit-status", "race.on-pit-road", "race.safety-car-status", "race.flag-status", "session.session-flags"];
    for (const id of ids) {
      const index = this.slots.get(id);
      const value = index === undefined ? undefined : values[index];
      if (value?.state === "ok" && (id === "race.pit-status" || id === "race.on-pit-road" ? isPitStatus(value.value) : isCautionStatus(id, value.value))) return false;
    }
    return true;
  }

}
