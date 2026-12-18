import { subscribe, type PipelineEvent } from "@raceiq/event-pipeline";
import type { ResolvedValue } from "@raceiq/shared/telemetry/resolver/contracts";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type { RaceEngineerTriggerBatchV1, RaceEngineerTriggerEventV1 } from "./race-engineer-triggers/contracts";
import { extractLiveEngineerSemanticInput, type LiveEngineerPaceInput } from "./live-engineer-semantic-input";
import {
  createLiveEngineerVoiceLine as createVoiceLine,
  type LiveEngineerCalloutMessageV3,
  type LiveEngineerDeliveryStatusV3,
  type LiveEngineerVoiceLineMessageV3,
  type LiveEngineerVoiceRequestV3,
  type OpponentPaceCalloutMessageV3,
  type SpotterCalloutMessageV3,
  type RaceEngineerCalloutMessageV3,
} from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { OpponentPaceTracker, type OpponentLapFactV1, type PlayerLapForPaceV1 } from "./opponent-pace-tracker";
import { LiveEngineerRuntime, type LiveEngineerRuntimeCandidate } from "./live-engineer-runtime";
import { composeRadioMessage, renderOpponentPace, renderSpotter, renderRaceEngineerEvent, type LiveEngineerRenderedSpeech } from "./live-engineer-renderer";
import { strategyEventToTrigger, type StrategyEventInput } from "./race-engineer-triggers/strategy-events";
import { SpotterTracker } from "./spotter-tracker";
import { CAUTION_SEMANTIC_IDS, isCautionStatus, isPitStatus } from "./race-engineer-triggers/status";
import type { SpotterStateV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";

export type LiveEngineerVoiceLineOptions =
  | { mode: "automatic" }
  | { mode: "exact-response"; requestId: string };

export interface LiveEngineerVoiceEngineOptions {
  emit: (message: LiveEngineerCalloutMessageV3 | LiveEngineerVoiceLineMessageV3) => void;
  allowUnsupportedGame?: boolean;
  isEnabled?: () => boolean;
  onCandidate?: (candidate: LiveEngineerRuntimeCandidate, frame: LiveResolvedSemanticFrame) => void;
  onDecision?: (candidate: LiveEngineerRuntimeCandidate, reason: string, frame: LiveResolvedSemanticFrame) => void;
  onSelected?: (candidate: LiveEngineerRuntimeCandidate, frame: LiveResolvedSemanticFrame) => void;
  onSpotterEvent?: (event: unknown, frame: LiveResolvedSemanticFrame) => void;
}


const NON_ACTIONABLE_AUTOMATIC_EVENTS = new Set(["position-changed", "opponent-lap-completed", "spotter-position"]);
const PACE_LOSS_RESET_FRAMES = 90;
const NO_COOLDOWN_EVENTS = new Set(["damage-reported", "lap-completed", "replacement-plan-created", "plan-switched", "plan-adopted"]);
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

export class LiveEngineerVoiceEngine {
  readonly triggerDiagnostics: RaceEngineerTriggerEventV1[] = [];
  private readonly options: LiveEngineerVoiceEngineOptions;
  private readonly emitMessage: LiveEngineerVoiceEngineOptions["emit"];
  private readonly tracker = new OpponentPaceTracker();
  private readonly spotter = new SpotterTracker();
  private readonly accSpotterCars = new Set<number>();
  private readonly runtime = new LiveEngineerRuntime({
    maxQueue: 3,
    now: () => this.runtimeClockMs,
    revalidate: (candidate) => candidate.actionKey !== "opponent-pace-status" ||
      (this.paceAvailable && candidate.sourceSequence > this.lastPaceLossSequence && this.currentContextEligible()),
  });
  private runtimeClockMs = 0;
  private readonly decisions = new Map<string, OpponentPaceCalloutMessageV3>();
  private readonly diagnostics = new Map<string, LiveEngineerDeliveryStatusV3["status"]>();
  private readonly triggerEvents = new Map<string, RaceEngineerTriggerEventV1>();
  private latest: LiveResolvedSemanticFrame | null = null;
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
  private lastFlagSegment: string | undefined;
  constructor(options: LiveEngineerVoiceEngineOptions) {
    this.options = options;
    this.emitMessage = (message) => options.emit(message.type === "live-engineer-voice-line" ? { ...message, issuedSessionTimeMs: this.runtimeClockMs } : message);
  }

  attachEventPipeline(): void {
    this.detachEventPipeline();
    const unsubscribeBatches = subscribe({ source: "race-engineer", type: "trigger-batch" }, (event) => {
      if (this.options.isEnabled && !this.options.isEnabled()) return;
      this.consume(event.payload as RaceEngineerTriggerBatchV1);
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
    const triggers: RaceEngineerTriggerEventV1[] = [];
    for (const event of events) {
      if (this.seenStrategyEventIds.has(event.id)) continue;
      const trigger = strategyEventToTrigger(event, anchor);
      if (!trigger) continue;
      this.seenStrategyEventIds.add(event.id);
      if (this.seenStrategyEventIds.size > SEEN_STRATEGY_EVENT_LIMIT) this.seenStrategyEventIds.delete(this.seenStrategyEventIds.values().next().value!);
      triggers.push(trigger);
    }
    if (!triggers.length) return;
    this.triggerDiagnostics.push(...triggers);
    if (this.triggerDiagnostics.length > 64) this.triggerDiagnostics.splice(0, this.triggerDiagnostics.length - 64);
    this.submitTriggerEvents(triggers, frame);
  }

  private submitTriggerEvents(events: readonly RaceEngineerTriggerEventV1[], frame: LiveResolvedSemanticFrame): void {
    for (const event of events) {
      const { position, previous } = event.payload;
      const positionGained = event.eventKey === "position-changed" && typeof position === "number" && typeof previous === "number" && position < previous;
      if (NON_ACTIONABLE_AUTOMATIC_EVENTS.has(event.eventKey) && !positionGained) continue;
      // Damage detector owns per-zone debounce and rearming; global cooldown would hide a new impact.
      const candidate: LiveEngineerRuntimeCandidate = {
        candidateId: event.triggerId, actionKey: event.eventKey, cooldownGroup: NO_COOLDOWN_EVENTS.has(event.eventKey) ? event.triggerId : `race-engineer:${event.family}:${event.eventKey}:${JSON.stringify(event.payload)}`, sourceFactIds: [...event.evidenceSemanticIds], policyVersion: "race-engineer-v3",
        renderParameters: { triggerFamily: event.family, eventKey: event.eventKey, payload: event.payload, source: event.source },
        sessionId: event.sessionId, timelineEpoch: event.timelineEpoch, sourceSequence: event.sourceSequence, priority: event.severity === "critical" ? "high" : event.severity === "warning" ? "normal" : "low", createdSessionTimeMs: event.sessionTimeMs, expiresSessionTimeMs: event.sessionTimeMs + 12_000,
      };
      const submission = this.runtime.submit(candidate);
      this.options.onCandidate?.(candidate, frame);
      this.options.onDecision?.(candidate, submission.reason, frame);
      if (submission.reason === "selected") {
        this.triggerEvents.set(event.triggerId, event);
        while (this.triggerEvents.size > 64) this.triggerEvents.delete(this.triggerEvents.keys().next().value!);
      }
    }
    this.emitSelected(this.runtime.selectReady(this.runtimeClockMs, MAX_MERGED_CALLOUTS), frame);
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
      const decisionId = event ? `${event.triggerId}/race-engineer-v3` : "";
      const rendered = event ? renderRaceEngineerEvent(event, { voiceMode: "automatic", seed: decisionId }) : null;
      const flagSegment = rendered?.segmentIds.find((id) => id.endsWith("-flag") || id === FLAGS_CLEARED_SEGMENT);
      // Green and clear mean the same thing to the driver, whether the session start or the flag status said it first.
      const redundantFlag = flagSegment !== undefined && Object.hasOwn(REDUNDANT_FLAG_FOLLOW_UPS, `${this.lastFlagSegment}>${flagSegment}`);
      if (flagSegment !== undefined) this.lastFlagSegment = flagSegment;
      if (!event || !rendered || redundantFlag) {
        this.takePendingLapVoice(batch);
        continue;
      }
      const callout: RaceEngineerCalloutMessageV3 = { type: "live-engineer-callout", protocolVersion: 3, decisionId, candidateId: event.triggerId, family: "race-engineer", sessionId: event.sessionId, timelineEpoch: event.timelineEpoch, sourceSequence: event.sourceSequence, priority: candidate.priority, createdSessionTimeMs: candidate.createdSessionTimeMs, expiresSessionTimeMs: candidate.expiresSessionTimeMs, render: { renderingVersion: "race-engineer-v1", text: rendered.text, textKey: event.eventKey, parameters } };
      this.takePendingLapVoice(batch);
      this.emitMessage(callout);
      if (event.eventKey === "lap-completed" && this.armed) {
        this.pendingLapVoice = { callout, rendered, lapNumber: Number(event.payload.lap ?? event.payload.lapNumber) };
      } else if (rendered.segmentIds.length) {
        batch.callouts.push(callout);
        batch.renders.push(rendered);
      }
    }
    this.emitBatch(batch);
  }

  consume(input: LiveResolvedSemanticFrame | RaceEngineerTriggerBatchV1): void {
    const batch = "events" in input ? input as RaceEngineerTriggerBatchV1 : undefined;
    const frame = batch ? batch.semanticFrame : input as LiveResolvedSemanticFrame;
    if (!frame) return;
    const key = `${frame.simulator}/${frame.sessionId ?? "none"}/${frame.streamId}`;
    const targetEpoch = batch?.timelineEpoch ?? (key === this.streamKey ? this.timelineEpoch : this.timelineEpoch + 1);
    if (key !== this.streamKey || targetEpoch !== this.timelineEpoch) {
      this.reset();
      this.streamKey = key;
      this.timelineEpoch = targetEpoch;
      this.tracker.reset(this.timelineEpoch);
      this.runtime.reset(String(frame.sessionId ?? ""), this.timelineEpoch);
    }
    if (batch) {
      this.triggerDiagnostics.push(...batch.events);
      if (this.triggerDiagnostics.length > 64) this.triggerDiagnostics.splice(0, this.triggerDiagnostics.length - 64);
    }
    this.runtimeClockMs = observedMs(frame.observedAt);
    const semanticInput = extractLiveEngineerSemanticInput(frame);
    const values = semanticInput.values;
    this.syncSlots(frame.ids);
    this.latest = frame;
    this.paceAvailable = semanticInput.pace !== null;
    if (!this.paceAvailable) {
      this.lastPaceLossSequence = frame.sequence;
      this.paceLossFrames += 1;
      const sourceLost = frame.opponentSource != null && frame.opponentSource.state !== "available";
      if (sourceLost || this.paceLossFrames >= PACE_LOSS_RESET_FRAMES) {
        this.tracker.reset(this.timelineEpoch);
        this.previousCompetitorLaps.clear();
        this.decisions.clear();
      }
    } else {
      this.paceLossFrames = 0;
    }
    const batchSelection = !!batch;
    if (batch) this.submitTriggerEvents(batch.events, frame);
    if (frame.simulator === "acc") this.processACCSpotter(frame);
    else if (frame.simulator === "iracing") this.processIRacingSpotter(frame);
    const caution = CAUTION_SEMANTIC_IDS.some((id) => {
      const resolved = values.get(id);
      return resolved?.state === "ok" && isCautionStatus(id, resolved.value);
    });
    if (semanticInput.pace) this.addOpponentFacts(semanticInput.pace, frame);
    const lapState = semanticInput.lapState;
    if (!lapState) return;
    if (!this.armed) {
      this.armed = true;
      this.previousPlayerLap = lapState.lapNumber;
      this.playerLapInvalid = !lapState.currentLapValid;
      return;
    }
    if (lapState.lapNumber === this.previousPlayerLap) {
      this.playerLapInvalid ||= !lapState.currentLapValid;
      return;
    }
    if (lapState.lapNumber < this.previousPlayerLap) {
      this.previousPlayerLap = lapState.lapNumber;
      this.playerLapInvalid = !lapState.currentLapValid;
      return;
    }
    const completedLap = this.previousPlayerLap;
    const eligible = !this.playerLapInvalid && !lapState.inPit && !caution;
    this.previousPlayerLap = lapState.lapNumber;
    this.playerLapInvalid = !lapState.currentLapValid;
    if (!eligible || !semanticInput.pace) return;
    const { pace } = semanticInput;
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

  handle(message: LiveEngineerVoiceRequestV3 | LiveEngineerDeliveryStatusV3): LiveEngineerVoiceLineMessageV3 | void {
    if (message.type === "live-engineer-delivery-status") {
      const previous = this.diagnostics.get(message.deliveryId);
      if (previous && ["completed", "failed", "muted", "preempted", "unsupported"].includes(previous)) return;
      this.diagnostics.delete(message.deliveryId);
      this.diagnostics.set(message.deliveryId, message.status);
      while (this.diagnostics.size > 64) this.diagnostics.delete(this.diagnostics.keys().next().value!);
      return;
    }
    const callout = this.decisions.get(message.decisionId);
    if (!callout || !this.latest || callout.sessionId !== String(this.latest.sessionId ?? "") || callout.timelineEpoch !== this.timelineEpoch || callout.expiresSessionTimeMs <= observedMs(this.latest.observedAt)) return;
    const render = renderOpponentPace(callout.render.parameters, { voiceMode: "exact-response", seed: callout.decisionId });
    if (!render.segmentIds.length || !this.currentContextEligible()) return;
    return { ...createLiveEngineerVoiceLine(callout, render.segmentIds, render.text, { mode: "exact-response", requestId: message.requestId }), issuedSessionTimeMs: this.runtimeClockMs };
  }

  reset(): void {
    this.tracker.reset(this.timelineEpoch);
    this.spotter.reset();
    this.accSpotterCars.clear();
    this.decisions.clear();
    this.diagnostics.clear();
    this.triggerEvents.clear();
    this.triggerDiagnostics.length = 0;
    this.latest = null;
    this.slots.clear();
    this.slotIds = null;
    this.paceLossFrames = 0;
    this.lastFlagSegment = undefined;
    this.armed = false;
    this.previousPlayerLap = 0;
    this.playerLapInvalid = false;
    this.previousCompetitorLaps.clear();
    this.paceAvailable = false;
    this.lastPaceLossSequence = -1;
    this.pendingLapVoice = null;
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
  private processACCSpotter(frame: LiveResolvedSemanticFrame): void {
    if (frame.opponentSource && frame.opponentSource.state !== "available") {
      this.spotter.reset();
      this.accSpotterCars.clear();
      return;
    }
    const read = (id: string): ResolvedValue<unknown> | undefined => {
      const index = this.slots.get(id);
      return index === undefined ? undefined : frame.values[index];
    };
    const scalar = (id: string): number | undefined => {
      const value = read(id);
      return value?.state === "ok" && value.freshness === "fresh" && finite(value.value) ? value.value : undefined;
    };
    const stringScalar = (id: string): string | undefined => {
      const value = read(id);
      return value?.state === "ok" && value.freshness === "fresh" && typeof value.value === "string" ? value.value : undefined;
    };
    const array = (id: string): readonly unknown[] | undefined => {
      const value = read(id);
      return value?.state === "ok" && value.freshness === "fresh" && Array.isArray(value.value) ? value.value : undefined;
    };
    const playerX = scalar("motion.position-x");
    const playerZ = scalar("motion.position-z");
    const playerSpeed = scalar("motion.speed");
    const yaw = scalar("motion.yaw");
    const playerIndex = scalar("identity.player-car-index");
    const playerPit = stringScalar("race.pit-status");
    const phase = scalar("session.session-state");
    const indexes = array("race.competitor.car-index");
    const connected = array("race.competitor.connected");
    const positionsX = array("motion.competitor.position-x");
    const positionsZ = array("motion.competitor.position-z");
    const speeds = array("motion.competitor.speed");
    const pits = array("race.competitor.pit-status");
    if ([playerX, playerZ, playerSpeed, yaw, playerIndex, phase].some((value) => value === undefined) || !playerPit || !indexes || !connected || !positionsX || !positionsZ || !speeds || !pits) {
      this.spotter.reset();
      this.accSpotterCars.clear();
      return;
    }
    if (indexes.length === 0 || indexes.length > 64 || !indexes.every((index) => finite(index) && Number.isInteger(index) && index >= 0) ||
      new Set(indexes).size !== indexes.length || !indexes.includes(playerIndex) || connected[indexes.indexOf(playerIndex)] !== true ||
      new Set([indexes.length, connected.length, positionsX.length, positionsZ.length, speeds.length, pits.length]).size !== 1 ||
      !positionsX.every(finite) || !positionsZ.every(finite) || !speeds.every(finite) || !connected.every((value) => typeof value === "boolean") || !pits.every((value) => typeof value === "string")) {
      this.spotter.reset();
      this.accSpotterCars.clear();
      return;
    }
    // A disappeared or disconnected row is lost evidence, not physical clearance.
    for (let i = 0; i < indexes.length; i += 1) {
      if (connected[i] === true) this.accSpotterCars.delete(indexes[i] as number);
    }
    if (this.accSpotterCars.size) this.spotter.reset();
    this.accSpotterCars.clear();
    const pitContext = isPitStatus(playerPit);
    const formationLap = phase === 2 || phase === 3 || phase === 4;
    const cautionContext = CAUTION_SEMANTIC_IDS.some((id) => {
      const value = read(id);
      return value?.state === "ok" && isCautionStatus(id, value.value);
    });
    const opponents = [];
    for (let i = 0; i < indexes.length; i += 1) {
      if (connected[i] === true && indexes[i] !== playerIndex) this.accSpotterCars.add(indexes[i] as number);
      if (indexes[i] === playerIndex || connected[i] !== true || isPitStatus(pits[i]) || !finite(positionsX[i]) || !finite(positionsZ[i]) || !finite(speeds[i])) continue;
      opponents.push({ id: String(indexes[i]), x: positionsX[i] as number, z: positionsZ[i] as number, speedMps: speeds[i] as number });
    }
    const events = this.spotter.update({ sessionId: String(frame.sessionId ?? ""), timelineEpoch: this.timelineEpoch, sourceSequence: frame.sequence, sessionTimeMs: this.runtimeClockMs, player: { x: playerX as number, z: playerZ as number, rotationRad: yaw as number, speedMps: playerSpeed as number, widthM: 1.8, lengthM: 4.8 }, opponents, pitContext, formationLap: formationLap || phase !== 5, cautionContext });
    if (phase !== 5) return;
    this.emitSpotterEvents(events, frame);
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

  private freshValue(frame: LiveResolvedSemanticFrame, id: string): unknown {
    const index = this.slots.get(id);
    const value = index === undefined ? undefined : frame.values[index];
    return value?.state === "ok" && value.freshness === "fresh" ? value.value : undefined;
  }

  private processIRacingSpotter(frame: LiveResolvedSemanticFrame): void {
    const carLeftRight = this.freshValue(frame, "identity.car-left-right");
    if (!finite(carLeftRight)) {
      this.spotter.reset();
      return;
    }
    const phase = this.freshValue(frame, "session.session-state");
    const speed = this.freshValue(frame, "motion.speed");
    const events = this.spotter.updateNative({
      sessionId: String(frame.sessionId ?? ""),
      timelineEpoch: this.timelineEpoch,
      sourceSequence: frame.sequence,
      sessionTimeMs: this.runtimeClockMs,
      carLeftRight,
      playerSpeedMps: finite(speed) ? speed : undefined,
      formationLap: phase === 2 || phase === 3 || phase === 4,
      pitContext: isPitStatus(this.freshValue(frame, "race.on-pit-road")) || isPitStatus(this.freshValue(frame, "race.pit-status")),
      cautionContext: CAUTION_SEMANTIC_IDS.some((id) => isCautionStatus(id, this.freshValue(frame, id))),
    });
    this.emitSpotterEvents(events, frame);
  }

  private emitSpotterEvents(events: readonly { state: Exclude<SpotterStateV1, "clear">; side: "left" | "right"; overlapCount: number; sourceSequence: number; sessionTimeMs: number; opponentIds: readonly string[] }[], frame: LiveResolvedSemanticFrame): void {
    const batch: VoiceBatch = { callouts: [], renders: [] };
    for (const event of events) {
      this.options.onSpotterEvent?.(event, frame);
      const candidateId = `${frame.sessionId ?? "none"}/${this.timelineEpoch}/${event.sourceSequence}/${event.state}/${event.opponentIds.join(",")}`;
      const rendered = renderSpotter(event.state, `${candidateId}/spotter-v1`);
      const callout: SpotterCalloutMessageV3 = { type: "live-engineer-callout", protocolVersion: 3, decisionId: `${candidateId}/spotter-v1`, candidateId, family: "spotter", sessionId: String(frame.sessionId ?? ""), timelineEpoch: this.timelineEpoch, sourceSequence: event.sourceSequence, priority: "high", createdSessionTimeMs: event.sessionTimeMs, expiresSessionTimeMs: event.sessionTimeMs + 2_000, render: { renderingVersion: "spotter-v1", textKey: rendered.textKey as SpotterCalloutMessageV3["render"]["textKey"], parameters: { state: event.state, overlapCount: event.opponentIds.length } } };
      this.emitMessage(callout);
      batch.callouts.push(callout);
      batch.renders.push(rendered);
    }
    this.emitBatch(batch);
  }

  private takePendingLapVoice(batch: VoiceBatch): void {
    if (!this.pendingLapVoice) return;
    batch.callouts.push(this.pendingLapVoice.callout);
    batch.renders.push(this.pendingLapVoice.rendered);
    this.pendingLapVoice = null;
  }

  private emitBatch(batch: VoiceBatch): void {
    const first = batch.callouts[0];
    if (!first) return;
    const composed = composeRadioMessage(batch.renders, first.decisionId, first.family === "spotter" ? "plain" : "spoken");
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
    const rendered = renderOpponentPace(parameters, { continuation: chainedLap !== null, seed: decisionId });
    const callout: OpponentPaceCalloutMessageV3 = { type: "live-engineer-callout", protocolVersion: 3, decisionId: `${candidate.candidateId}/opponent-pace-v1`, candidateId: candidate.candidateId, family: "opponent-pace", sessionId: candidate.sessionId, timelineEpoch: candidate.timelineEpoch, sourceSequence: candidate.sourceSequence, priority: candidate.priority, createdSessionTimeMs: observedMs(frame.observedAt), expiresSessionTimeMs: observedMs(frame.observedAt) + 12_000, render: { renderingVersion: "opponent-pace-v1", textKey: rendered.textKey as OpponentPaceCalloutMessageV3["render"]["textKey"], parameters } };
    this.decisions.set(callout.decisionId, callout);
    while (this.decisions.size > 64) this.decisions.delete(this.decisions.keys().next().value!);
    this.takePendingLapVoice(batch);
    this.emitMessage(callout);
    batch.callouts.push(callout);
    batch.renders.push(rendered);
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
