import type { GameId } from "@raceiq/shared/games/ids";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { getTireThresholds } from "@raceiq/shared/racing/live/tire-thresholds";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { RACE_ENGINEER_CALLOUT_SEMANTIC_IDS } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import { liveEngineerPaceRequiredSemanticIds, liveEngineerRequiredSemanticIds, liveEngineerSpotterSemanticIds } from "@raceiq/telemetry-core/telemetry/live/semantics";
import type { LiveEngineerSessionReplayV1, LiveEngineerReplayAnnotationV1, LiveEngineerReplayFrameV1, LiveEngineerReplayLapV1, LiveEngineerReplaySourceProfileV1, LiveEngineerCalloutSystemV1, LiveEngineerAvailabilityTransitionV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";
import { LiveTelemetryProjector } from "@raceiq/telemetry-core/telemetry/live-projector";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import { RACE_EVENT_DETECTORS, RaceEventDetector, evaluateRaceEngineerAvailability, gameRequirements, type RaceEventDetectorDescriptor } from "./race-events/detector";
import { LiveEngineerVoiceEngine } from "./live-engineer-voice-engine";
import type { RaceEventBatchV1, RaceEventV1, ScreenPenaltyReading } from "./race-events/contracts";
import { GapTrendTracker } from "./gap-trend";
import { ProximityRadar, isProximityMuted, semanticFrameTimeMs } from "./proximity-radar";
import { renderOpponentPace } from "./live-engineer-renderer";
import type { LiveEngineerRuntimeCandidate } from "./live-engineer-runtime";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { LiveEngineerCalloutMessageV3, LiveEngineerVoiceLineMessageV3 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";

import { isLiveEngineerSubsystemSupported } from "@raceiq/shared/platform/runtime/release-feature-flags";
export type LiveEngineerReplayScenario = "fuel-warning-escalation" | "critical-fuel-pit-sequence" | "sufficient-fuel-control" | "scheduled-pit-sequence" | "f1-opponent-lap-pace";
export interface LiveEngineerSessionReplayInput {
  session: { id: number; gameId?: GameId; carId?: string; trackId?: string };
  laps: readonly LapMeta[];
  packets: readonly TelemetryPacket[];
  sourceProfile: LiveEngineerReplaySourceProfileV1;
  scenario?: LiveEngineerReplayScenario;
  compactTimeline?: boolean;
  policyFactory?: ConstructorParameters<typeof LiveEngineerVoiceEngine>[0]["policyFactory"];
  trackCorridor?: { leftEdge: readonly Point[]; rightEdge: readonly Point[] } | null;
}

const REPLAY_VALUE_IDS = new Set([
  "motion.position-x", "motion.position-z", "motion.yaw", "motion.speed", "motion.acceleration-x", "motion.acceleration-z", "motion.angular-velocity-y",
  "timing.lap-number", "timing.lap-fraction", "timing.current-lap", "timing.distance-traveled", "timing.last-lap",
  "inputs.accel", "inputs.brake", "inputs.steer", "inputs.gear", "inputs.clutch",
  "engine.current-engine-rpm", "engine.boost", "engine.power", "engine.torque",
  "fuel.fuel", "fuel.fuel-capacity", "fuel.remaining-volume", "fuel.fuel-percent", "fuel.fuel-per-lap",
  "brakes.brake-bias", "brakes.brake-temp",
  "tire.temperature.core", "tire.temperature.surface.representative", "tire.temperature.carcass.middle",
  "tires.tire-wear", "tires.tire-pressure", "tires.tire-slip-ratio", "tires.tire-slip-angle", "tires.normalized-tire-slip-angle", "tires.tire-combined-slip", "tires.wheel-rotation-speed", "tires.wheel-on-rumble-strip", "tires.wheel-in-puddle-depth",
  "suspension.norm-suspension-travel", "suspension.suspension-travel-m",
  "identity.player-track-surface", "identity.car-id", "identity.player-car-index", "identity.player-car-class-id",
  "race.pit-status", "race.on-pit-road",
  "race.competitor.car-index", "race.competitor.driver-id", "race.competitor.driver-name", "race.competitor.car-class-id", "race.competitor.car-class-name", "race.competitor.laps-complete", "race.competitor.pit-status", "race.competitor.connected", "race.competitor.position", "race.competitor.pit-stops", "race.competitor.track-location",
  "timing.competitor.last-lap-time", "timing.competitor.last-lap-valid", "timing.competitor.gap-to-ahead", "timing.competitor.gap-to-leader",
  "timing.sector.competitor-last.s1", "timing.sector.competitor-last.s2", "timing.sector.competitor-last.s3",
  "tires.competitor.age", "tires.competitor.compound",
  "damage.front-left-wing-damage", "damage.front-right-wing-damage", "damage.rear-wing-damage",
  "damage.floor-damage", "damage.diffuser-damage", "damage.sidepod-damage",
]);
const scalar = (value: unknown): number | string | boolean | null | readonly (number | string | boolean | null)[] => {
  if (value === null || typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map((item) => scalar(item) as number | string | boolean | null);
  return null;
};
const frameEvidence = (frame: LiveResolvedSemanticFrame): Pick<LiveEngineerReplayFrameV1, "values" | "states" | "freshness"> => {
  const values: Record<string, LiveEngineerReplayFrameV1["values"][string]> = {};
  const states: Record<string, LiveEngineerReplayFrameV1["states"][string]> = {};
  const freshness: Record<string, LiveEngineerReplayFrameV1["freshness"][string]> = {};
  frame.ids.forEach((id, index) => {
    if (!REPLAY_VALUE_IDS.has(id)) return;
    const resolved = frame.values[index];
    values[id] = scalar(resolved?.value);
    states[id] = resolved?.state ?? "missing";
    freshness[id] = resolved?.freshness ?? "unknown";
  });
  return { values, states, freshness };
};

const findFrameIndex = (frames: readonly LiveEngineerReplayFrameV1[], sequence: number): number => {
  const exact = frames.findIndex((frame) => frame.sourceSequence === sequence);
  return exact >= 0 ? exact : Math.max(0, frames.length - 1);
};
interface ReplayScenarioPlan {
  warningIndex: number;
  criticalIndex: number;
  pitThisLapIndex: number;
  pitUrgencyIndex: number;
  lastIndex: number;
}
const buildReplayScenarioPlan = (packets: readonly TelemetryPacket[]): ReplayScenarioPlan => {
  const lapNumbers = [...new Set(packets.map((packet) => packet.LapNumber))];
  if (lapNumbers.length < 3) throw new Error("Synthetic scenarios require at least three replayable laps");
  const warningLapStart = packets.findIndex((packet) => packet.LapNumber === lapNumbers.at(-2));
  const finalLapStart = packets.findIndex((packet) => packet.LapNumber === lapNumbers.at(-1));
  const lastIndex = packets.length - 1;
  const warningIndex = warningLapStart + 1;
  const criticalIndex = finalLapStart + 1;
  const pitUrgencyIndex = lastIndex - 1;
  const pitThisLapIndex = Math.max(criticalIndex + 1, finalLapStart + Math.round((lastIndex - finalLapStart) * 0.2));
  if (warningIndex >= finalLapStart || pitThisLapIndex >= pitUrgencyIndex) throw new Error("Synthetic scenarios require three complete replayable laps");
  return { warningIndex, criticalIndex, pitThisLapIndex, pitUrgencyIndex, lastIndex };
};
const replaceAccScenarioPacket = (packet: TelemetryPacket, index: number, scenario: LiveEngineerReplayScenario, plan: ReplayScenarioPlan, fuelPerLap: number): TelemetryPacket => {
  if (!packet.acc) return packet;
  const fuelLaps = scenario === "scheduled-pit-sequence" ? 3 : index >= plan.criticalIndex ? 0.8 : index >= plan.warningIndex ? 1.8 : 3;
  const entersPit = scenario !== "fuel-warning-escalation" && index === plan.lastIndex;
  return { ...packet, Fuel: fuelPerLap * fuelLaps, acc: { ...packet.acc, pitStatus: entersPit ? "pit_lane" : "out" } };
};
const decisionIdFor = (candidate: LiveEngineerRuntimeCandidate): string => `${candidate.candidateId}/${candidate.policyVersion}`;

interface AccScenario { scenario: LiveEngineerReplayScenario; plan: ReplayScenarioPlan; fuelPerLap: number | null | undefined }
const accScenarioFor = ({ packets, scenario, sourceProfile }: LiveEngineerSessionReplayInput): AccScenario | null => {
  if (sourceProfile.gameId !== "acc" || !scenario || scenario === "f1-opponent-lap-pace") return null;
  const plan = buildReplayScenarioPlan(packets);
  return { scenario, plan, fuelPerLap: packets.find((packet) => packet.acc?.fuelPerLap && packet.acc.fuelPerLap > 0)?.acc?.fuelPerLap };
};

const SIMULATED_PIT_ENTRY_M = 11_000;
interface SimulatedFuel { startingLitres: number; note: string }
const simulatedFuelFor = ({ scenario, sourceProfile }: LiveEngineerSessionReplayInput): SimulatedFuel | null => {
  if (sourceProfile.gameId !== "fm-2023" || (scenario !== "critical-fuel-pit-sequence" && scenario !== "sufficient-fuel-control")) return null;
  const startingLitres = scenario === "sufficient-fuel-control" ? 12 : 5.5;
  return { startingLitres, note: `Synthetic fuel: 2 L per 4 km, starting at ${startingLitres} L. Simulated pit entry at ${SIMULATED_PIT_ENTRY_M} m of recorded driving distance; not a measured track landmark.` };
};
const applySimulatedFuel = (ids: readonly string[], values: LiveResolvedSemanticFrame["values"][number][], distance: number, fuel: SimulatedFuel): void => {
  if (!Number.isFinite(distance)) return;
  const volume = Math.max(0, fuel.startingLitres - Math.max(0, distance) / 2_000);
  const simulated = { "fuel.remaining-volume": volume, "fuel.fuel-per-lap": 2, "fuel.laps-remaining": volume / 2 } as const;
  for (const id of Object.keys(simulated) as (keyof typeof simulated)[]) {
    const slot = ids.indexOf(id);
    const value = values[slot];
    if (value) values[slot] = { ...value, state: "ok", freshness: "fresh", value: simulated[id], limitations: [fuel.note] };
  }
};

class ReplayClock {
  timelineMs = 0;
  capturedTimestamp: number | null = null;
  private readonly sourceClockCaptured: boolean;
  constructor(sourceClockCaptured: boolean) { this.sourceClockCaptured = sourceClockCaptured; }

  advance(sourceTimestampMs: number, index: number): void {
    const previous = this.capturedTimestamp;
    this.capturedTimestamp = this.sourceClockCaptured && Number.isFinite(sourceTimestampMs) ? sourceTimestampMs : null;
    if (index === 0) return;
    this.timelineMs += this.capturedTimestamp !== null && previous !== null ? Math.max(0, this.capturedTimestamp - previous) : 10;
  }
}

interface ReplayMessage { message: LiveEngineerCalloutMessageV3 | LiveEngineerVoiceLineMessageV3; frame: LiveResolvedSemanticFrame }
interface ReplayLog {
  frames: LiveEngineerReplayFrameV1[];
  annotations: LiveEngineerReplayAnnotationV1[];
  messages: ReplayMessage[];
  latestFrame: LiveResolvedSemanticFrame | null;
}
type AnnotationDetails = Partial<LiveEngineerReplayAnnotationV1>;
const annotationLapNumber = (frame: LiveResolvedSemanticFrame, replayFrame: LiveEngineerReplayFrameV1): number | null => {
  const resolved = frame.values[frame.ids.indexOf("timing.lap-number")]?.value;
  if (typeof resolved === "number") return resolved;
  const recorded = replayFrame.values["timing.lap-number"];
  return typeof recorded === "number" ? recorded : null;
};
const addAnnotation = (log: ReplayLog, stage: LiveEngineerReplayAnnotationV1["stage"], action: string, frame: LiveResolvedSemanticFrame, details: AnnotationDetails): void => {
  const { family = "live-spotter", candidateId = null, decisionId = null, priority = null, reason = null, payload = null, evidence = [], renderedText = null, segmentIds = [], audioLineId } = details;
  const frameIndex = findFrameIndex(log.frames, frame.sequence);
  const replayFrame = log.frames[frameIndex]!;
  const id = `${stage}/${frame.sequence}/${log.annotations.filter((item) => item.frameIndex === frameIndex && item.stage === stage).length}`;
  const lapNumber = details.lapNumber ?? annotationLapNumber(frame, replayFrame);
  log.annotations.push({ id, frameIndex, timelineMs: replayFrame.timelineMs, lapNumber, position: null, stage, family, action, candidateId, decisionId, priority, reason, payload, evidence, renderedText, segmentIds, ...(audioLineId ? { audioLineId } : {}) });
};
const candidateDetails = (candidate: LiveEngineerRuntimeCandidate): AnnotationDetails => ({ candidateId: candidate.candidateId, priority: candidate.priority, payload: candidate.renderParameters, evidence: candidate.sourceFactIds, family: "relation" in candidate.renderParameters ? "opponent-pace" : candidate.renderParameters.triggerFamily });
const createReplayVoiceEngine = (log: ReplayLog, policyFactory: LiveEngineerSessionReplayInput["policyFactory"]): LiveEngineerVoiceEngine => new LiveEngineerVoiceEngine({
  allowUnsupportedGame: true,
  policyFactory,
  emit: (message) => log.messages.push({ message, frame: log.latestFrame! }),
  onCandidate: (candidate, frame) => addAnnotation(log, "candidate", candidate.actionKey, frame, candidateDetails(candidate)),
  onDecision: (candidate, reason, frame) => addAnnotation(log, "decision", reason, frame, { ...candidateDetails(candidate), decisionId: decisionIdFor(candidate), reason }),
  onNoRule: (event, frame) => addAnnotation(log, "decision", "no-rule", frame, { family: event.family, candidateId: event.eventId, reason: "no-rule" }),
  onSelected: (candidate, frame) => addAnnotation(log, "selected", candidate.actionKey, frame, { ...candidateDetails(candidate), decisionId: decisionIdFor(candidate) }),
  onSpotterEvent: (event, frame) => addAnnotation(log, "spotter", "spotter-event", frame, { family: "live-spotter", payload: event }),
});

const triggerLapNumber = (event: RaceEventV1, packetLapNumber: number): number | undefined => {
  if (event.eventKey === "lap-completed" && typeof event.payload.lap === "number") return event.payload.lap;
  return Number.isFinite(packetLapNumber) ? packetLapNumber : undefined;
};
const annotatePitCallout = (log: ReplayLog, { scenario, plan }: AccScenario, index: number, frame: LiveResolvedSemanticFrame): void => {
  if (scenario !== "critical-fuel-pit-sequence" && scenario !== "scheduled-pit-sequence") return;
  if (index !== plan.pitThisLapIndex && index !== plan.pitUrgencyIndex) return;
  const urgent = index === plan.pitUrgencyIndex;
  const action = urgent ? "pit-pit-pit" : "pit-this-lap";
  const details: AnnotationDetails = {
    family: "Fuel",
    priority: urgent ? "critical" : "warning",
    payload: { scenario, sequenceStep: action },
    renderedText: urgent ? "Box box box." : "Box this lap.",
    audioLineId: action,
  };
  addAnnotation(log, "trigger", action, frame, details);
  addAnnotation(log, "voice-line", action, frame, details);
};

const MESSAGE_FAMILIES = { "opponent-pace": "opponent-pace", spotter: "live-spotter", "race-engineer": "Spotter" } as const;
const calloutText = (message: LiveEngineerCalloutMessageV3): string | null => {
  if ("text" in message.render) return message.render.text;
  return message.family === "opponent-pace" ? renderOpponentPace(message.render.parameters).text : null;
};
const annotateMessage = (log: ReplayLog, { message, frame }: ReplayMessage, lapNumber: number | undefined): void => {
  const { decisionId } = message;
  const candidateId = "candidateId" in message ? message.candidateId : undefined;
  const linked = log.annotations.find((annotation) => (candidateId && annotation.candidateId === candidateId) || annotation.decisionId === decisionId);
  const family = linked?.family ?? MESSAGE_FAMILIES[message.family];
  if (message.type !== "live-engineer-callout") {
    addAnnotation(log, "voice-line", message.family, frame, { family, decisionId, lapNumber, segmentIds: message.segmentIds });
    return;
  }
  addAnnotation(log, "callout", message.family, frame, { family, candidateId, decisionId, priority: message.priority, lapNumber, payload: message.render, renderedText: calloutText(message) });
  const { textKey } = message.render;
  if (message.family === "race-engineer" && (textKey === "pit-this-lap" || textKey === "pit-pit-pit")) {
    addAnnotation(log, "voice-line", message.family, frame, { family, decisionId, candidateId, lapNumber, audioLineId: textKey });
  }
};

type ReplaySystemObserver = (semanticFrame: LiveResolvedSemanticFrame, record: LiveEngineerReplayFrameV1, newSession: boolean) => boolean;
interface ReplaySystemSpec {
  systemId: LiveEngineerCalloutSystemV1["systemId"];
  descriptor: RaceEventDetectorDescriptor<any>;
  requiredSemanticIds: readonly string[];
  productionEligible: boolean;
  staticReason?: string;
}
const opponentSourceReason = (source: LiveEngineerReplayFrameV1["opponentSource"]): string | undefined => {
  if (!source) return "source-unavailable";
  return source.state === "available" ? undefined : source.reasonCode;
};
const createSystemObserver = (gameId: GameId, { systemId, descriptor, staticReason }: ReplaySystemSpec, system: LiveEngineerCalloutSystemV1, transitions: LiveEngineerAvailabilityTransitionV1[]): ReplaySystemObserver => {
  const needsOpponentSource = gameId === "acc" && (systemId === "opponent-pace" || systemId === "live-spotter");
  let previous: LiveEngineerAvailabilityTransitionV1["lifecycle"] | null = null;
  return (semanticFrame, record, newSession) => {
    if (newSession) previous = null;
    const evaluation = evaluateRaceEngineerAvailability(descriptor, semanticFrame, gameId);
    const unavailableReason = staticReason ?? (needsOpponentSource ? opponentSourceReason(record.opponentSource) : undefined);
    let lifecycle: LiveEngineerAvailabilityTransitionV1["lifecycle"] = "unavailable";
    if (!unavailableReason && evaluation.lifecycle === "ready") lifecycle = previous === "ready" || previous === "baseline" ? "ready" : "baseline";
    if (lifecycle === previous) return false;
    transitions.push({ frameIndex: record.frameIndex, lifecycle, reasonCode: unavailableReason || evaluation.reasonCode, dependencies: evaluation.dependencies });
    previous = lifecycle;
    system.lifecycle = lifecycle;
    return true;
  };
};
const buildReplaySystem = (gameId: GameId, spec: ReplaySystemSpec, observers: ReplaySystemObserver[]): LiveEngineerCalloutSystemV1 => {
  const { implementationStatus } = spec.descriptor;
  const transitions: LiveEngineerAvailabilityTransitionV1[] = [];
  const system: LiveEngineerCalloutSystemV1 = {
    systemId: spec.systemId,
    implementationStatus,
    productionEligible: spec.productionEligible,
    diagnosticEligible: true,
    lifecycle: "unavailable",
    transitions,
    requiredSemanticIds: spec.requiredSemanticIds,
    optionalSemanticIds: [],
  };
  if (implementationStatus === "implemented") observers.push(createSystemObserver(gameId, spec, system, transitions));
  else transitions.push({ frameIndex: 0, lifecycle: "unavailable", reasonCode: implementationStatus, dependencies: [] });
  return system;
};
const semanticSystemDescriptor = (requiredSemanticIds: readonly string[]): RaceEventDetectorDescriptor<any> =>
  ({ family: "Spotter", source: RACE_EVENT_DETECTORS[0]!.source, requiredSemanticIds: requiredSemanticIds as never, requiredGroups: [], implementationStatus: "implemented", createState: () => ({}), detect: () => null } as RaceEventDetectorDescriptor<any>);
const replaySystemSpecs = ({ gameId, opponentSourceCapture }: LiveEngineerReplaySourceProfileV1): ReplaySystemSpec[] => {
  const paceSemanticIds = liveEngineerPaceRequiredSemanticIds(gameId);
  const spotterSemanticIds = liveEngineerSpotterSemanticIds(gameId);
  const accSourceReason = gameId === "acc" && opponentSourceCapture?.status === "unavailable" ? "persisted-source-not-captured" : undefined;
  return [
    ...RACE_EVENT_DETECTORS.map((descriptor): ReplaySystemSpec => ({
      systemId: `race-engineer:${descriptor.family}`,
      descriptor,
      requiredSemanticIds: gameRequirements(descriptor, gameId),
      productionEligible: isLiveEngineerSubsystemSupported(gameId, "race-engineer"),
    })),
    { systemId: "opponent-pace", descriptor: semanticSystemDescriptor(paceSemanticIds), requiredSemanticIds: paceSemanticIds, productionEligible: isLiveEngineerSubsystemSupported(gameId, "opponent-pace"), staticReason: gameId === "ac-evo" ? "persisted-source-not-captured" : accSourceReason },
    { systemId: "live-spotter", descriptor: semanticSystemDescriptor(spotterSemanticIds), requiredSemanticIds: spotterSemanticIds, productionEligible: isLiveEngineerSubsystemSupported(gameId, "live-spotter"), staticReason: accSourceReason },
  ];
};

/** Of what the live board showed, a recording keeps only the driver's own penalty. */
const recordedPenalty = ({ screenPenalty: penalty, RacePosition: position }: TelemetryPacket): ScreenPenaltyReading[] =>
  penalty === undefined || !position ? [] : [{ role: "player", position, carKey: null, penalty }];

class ReplayEventSource {
  private readonly detector = new RaceEventDetector({ allowUnsupportedGame: true });
  private readonly radar = new ProximityRadar();
  private readonly gapTrends = new GapTrendTracker();
  constructor(gameId: GameId, trackCorridor: LiveEngineerSessionReplayInput["trackCorridor"]) {
    if (tryGetGame(gameId)) {
      const thresholds = getTireThresholds({}, gameId, "default");
      this.detector.setTireThresholds([thresholds, thresholds, thresholds, thresholds]);
    }
    this.gapTrends.setTrackCorridor(trackCorridor ?? null);
    this.detector.setTrackCorridor(trackCorridor ?? null);
  }

  detect(semanticFrame: LiveResolvedSemanticFrame, projectedRadar: LiveResolvedSemanticFrame | undefined, packet: TelemetryPacket, distanceToPitEntryM: number | undefined): RaceEventBatchV1 {
    const screenPenalties = recordedPenalty(packet);
    const { screenTotalLaps } = packet;
    if (!projectedRadar) return this.detector.detect(semanticFrame, { distanceToPitEntryM, screenPenalties, screenTotalLaps });
    const radarFrame = { ...projectedRadar, sequence: semanticFrame.sequence };
    const timeMs = semanticFrameTimeMs(radarFrame);
    const gapTrend = this.gapTrends.feed(radarFrame, timeMs);
    const { radar, spotter } = this.radar.feed(radarFrame, timeMs, undefined, isProximityMuted(packet));
    return this.detector.detect(semanticFrame, { distanceToPitEntryM, gapTrend, radar, spotter, screenPenalties, screenTotalLaps });
  }
}

class SessionReplayRun {
  readonly log: ReplayLog = { frames: [], annotations: [], messages: [], latestFrame: null };
  readonly systems: LiveEngineerCalloutSystemV1[];
  readonly simulatedFuel: SimulatedFuel | null;
  private readonly input: LiveEngineerSessionReplayInput;
  private readonly gameId: GameId;
  private readonly accScenario: AccScenario | null;
  private readonly projector: LiveTelemetryProjector;
  private readonly events: ReplayEventSource;
  private readonly engine: LiveEngineerVoiceEngine;
  private readonly clock: ReplayClock;
  private readonly observers: ReplaySystemObserver[] = [];
  private readonly lapBySequence = new Map<number, number>();
  private readonly compactTimeline: boolean;
  private readonly snapshotInterval: number;
  private nativeSession: number;

  constructor(input: LiveEngineerSessionReplayInput) {
    const { gameId, sourceClockCaptured } = input.sourceProfile;
    this.input = input;
    this.gameId = gameId;
    this.accScenario = accScenarioFor(input);
    this.simulatedFuel = simulatedFuelFor(input);
    const engineerSemanticIds = [...new Set([...liveEngineerRequiredSemanticIds(gameId), ...RACE_ENGINEER_CALLOUT_SEMANTIC_IDS, ...REPLAY_VALUE_IDS])];
    this.projector = new LiveTelemetryProjector({ engineerSemanticIds, allowUnsupportedGame: true, engineerEnabled: true });
    this.engine = createReplayVoiceEngine(this.log, input.policyFactory);
    this.events = new ReplayEventSource(gameId, input.trackCorridor);
    this.systems = replaySystemSpecs(input.sourceProfile).map((spec) => buildReplaySystem(gameId, spec, this.observers));
    this.clock = new ReplayClock(sourceClockCaptured);
    this.compactTimeline = input.compactTimeline ?? input.scenario === "f1-opponent-lap-pace";
    this.snapshotInterval = this.compactTimeline ? Math.max(1, Math.ceil(input.packets.length / 2_000)) : 1;
    this.nativeSession = input.session.id;
  }

  replayPacket(packet: TelemetryPacket, index: number): void {
    const { log, simulatedFuel } = this;
    const prior = this.input.packets[index - 1];
    const newSession = this.startsNewSession(packet, prior);
    const projection = this.projectPacket(packet, index, newSession);
    const values = [...projection.semanticFrame.values];
    const semanticFrame = { ...projection.semanticFrame, sequence: index, values };
    if (simulatedFuel) applySimulatedFuel(semanticFrame.ids, values, packet.DistanceTraveled, simulatedFuel);
    log.latestFrame = semanticFrame;
    const record = this.createRecord(index, projection.frame?.context.opponentSource ?? null);
    log.frames.push(record);
    const systemChanged = this.observeSystems(semanticFrame, record, newSession);
    const recordedCount = log.annotations.length + log.messages.length;
    this.engine.consume(this.detectEvents(semanticFrame, projection.radarFrame, packet));
    if (this.accScenario) annotatePitCallout(log, this.accScenario, index, projection.semanticFrame);
    const recorded = log.annotations.length + log.messages.length !== recordedCount;
    if (recorded || systemChanged || newSession || this.isSnapshot(packet, prior, index)) this.retainFrame(record, semanticFrame, packet.LapNumber);
    else log.frames.pop();
  }

  annotateMessages(): void {
    for (const replayMessage of this.log.messages) annotateMessage(this.log, replayMessage, this.lapBySequence.get(replayMessage.frame.sequence));
  }

  private startsNewSession(packet: TelemetryPacket, prior: TelemetryPacket | undefined): boolean {
    return this.compactTimeline && !!prior && packet.sessionUID !== prior.sessionUID;
  }

  private projectPacket(packet: TelemetryPacket, index: number, newSession: boolean): ReturnType<LiveTelemetryProjector["project"]> {
    const { accScenario, clock } = this;
    if (newSession) this.nativeSession++;
    const scenarioPacket = accScenario?.fuelPerLap ? replaceAccScenarioPacket(packet, index, accScenario.scenario, accScenario.plan, accScenario.fuelPerLap) : packet;
    clock.advance(scenarioPacket.TimestampMS, index);
    const projectionPacket = clock.capturedTimestamp === null ? { ...scenarioPacket, TimestampMS: clock.timelineMs } : scenarioPacket;
    return this.projector.project({ packet: projectionPacket, sessionId: this.nativeSession, receivedAtMs: clock.timelineMs });
  }

  private createRecord(index: number, opponentSource: LiveEngineerReplayFrameV1["opponentSource"]): LiveEngineerReplayFrameV1 {
    const { capturedTimestamp, timelineMs } = this.clock;
    const capturedDomain = this.gameId === "acc" ? "wall-clock" : "session";
    return { frameIndex: this.log.frames.length, sourceSequence: index, rawSourceTimestampMs: capturedTimestamp, rawSourceTimestampDomain: capturedTimestamp === null ? null : capturedDomain, timelineMs, triggerContext: {}, values: {}, states: {}, freshness: {}, opponentSource };
  }

  private observeSystems(semanticFrame: LiveResolvedSemanticFrame, record: LiveEngineerReplayFrameV1, newSession: boolean): boolean {
    let changed = false;
    for (const observe of this.observers) if (observe(semanticFrame, record, newSession)) changed = true;
    return changed;
  }

  private detectEvents(semanticFrame: LiveResolvedSemanticFrame, projectedRadar: LiveResolvedSemanticFrame | undefined, packet: TelemetryPacket): RaceEventBatchV1 {
    const batch = this.events.detect(semanticFrame, projectedRadar, packet, this.simulatedFuel ? SIMULATED_PIT_ENTRY_M - packet.DistanceTraveled : undefined);
    for (const event of batch.events) addAnnotation(this.log, "trigger", event.eventKey, semanticFrame, { family: event.family, candidateId: event.eventId, lapNumber: triggerLapNumber(event, packet.LapNumber), payload: event.payload, evidence: event.evidenceSemanticIds });
    return batch;
  }

  private isSnapshot(packet: TelemetryPacket, prior: TelemetryPacket | undefined, index: number): boolean {
    return index % this.snapshotInterval === 0 || index === this.input.packets.length - 1 || packet.LapNumber !== prior?.LapNumber;
  }

  private retainFrame(record: LiveEngineerReplayFrameV1, semanticFrame: LiveResolvedSemanticFrame, lapNumber: number): void {
    Object.assign(record, frameEvidence(semanticFrame));
    if (Number.isFinite(lapNumber)) this.lapBySequence.set(record.sourceSequence, lapNumber);
  }
}

const replayLap = (lap: LapMeta, frames: readonly LiveEngineerReplayFrameV1[]): LiveEngineerReplayLapV1 => {
  const matching = frames.filter((frame) => frame.values["timing.lap-number"] === lap.lapNumber);
  return { lapId: lap.id, lapNumber: lap.lapNumber, startFrameIndex: matching[0]?.frameIndex ?? null, endFrameIndex: matching.at(-1)?.frameIndex ?? null, metadata: { ...lap } };
};
const replayClockQuality = ({ gameId, sourceClockCaptured }: LiveEngineerReplaySourceProfileV1): LiveEngineerSessionReplayV1["clockQuality"] => {
  if (!sourceClockCaptured) return "nominal-100hz";
  return gameId === "acc" ? "captured" : "native-session";
};

export function runLiveEngineerSessionReplay(input: LiveEngineerSessionReplayInput): LiveEngineerSessionReplayV1 {
  const { packets, session, sourceProfile } = input;
  if (packets.length === 0) throw new Error("Session has no replayable packets");
  const run = new SessionReplayRun(input);
  for (const [index, packet] of packets.entries()) run.replayPacket(packet, index);
  run.annotateMessages();
  const { systems, simulatedFuel, log: { frames, annotations } } = run;
  return {
    sessionId: session.id,
    gameId: sourceProfile.gameId,
    car: { carId: session.carId ?? null },
    track: { trackId: session.trackId ?? null },
    executionMode: "diagnostic-all-games",
    sourceProfile,
    clockQuality: replayClockQuality(sourceProfile),
    frames,
    laps: input.laps.map((lap) => replayLap(lap, frames)),
    annotations,
    systems,
    warnings: simulatedFuel ? [...sourceProfile.limitations, simulatedFuel.note] : sourceProfile.limitations,
    sourceCounts: { packets: packets.length, annotations: annotations.length },
  };
}
