import { TrackCorridorIndex, type TrackEdges } from "../track-corridor";
import type { GameId } from "@raceiq/shared/games/ids";
import type { Point } from "@raceiq/shared/racing/tracks/geometry/types";
import type { FlagSectorScope } from "@raceiq/shared/racing/flag-sector-scope";
import {
  RACE_ENGINEER_AUTOMATIC_EVENTS,
  RACE_ENGINEER_EVENT_GROUPS,
  RACE_ENGINEER_EVENT_SOURCES,
  type RaceEngineerEventFamily,
} from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveRadarData } from "@raceiq/shared/telemetry/live/radar";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type {
  RaceEventBatchV1,
  RaceEventDraftV1,
  RaceEventV1,
  RaceEventDetectFunction,
  RaceEventResultV1, RaceEventContextV1 } from "./contracts";
import { createPreviousValueState, type PreviousValueState } from "./common";
import type { ScreenPenaltyReading, SpotterObservationV1, WheelTireThresholds } from "./contracts";
import { isNearPitLane } from "./pit-lane";
import { familyTrigger, supportedHandlers } from "./dispatch";
import { SOURCE_IDS } from "./sources";
import { RaceEventFrame, buildSemanticSlots } from "./frame";

type CapabilityState = "active" | "partial" | "unavailable";
type RaceEngineerImplementationStatus = "implemented" | "detector-not-implemented" | "renderer-unavailable" | "no-game-branch";
interface RaceEngineerCapability { state: CapabilityState; reasonCode?: string }
interface RaceEventDetectorOptions { allowUnsupportedGame?: boolean }
interface RaceEngineerSystemEvaluation {
  lifecycle: "unavailable" | "baseline" | "ready";
  reasonCode: string;
  dependencies: readonly {
    semanticId: string;
    state: LiveResolvedSemanticFrame["values"][number]["state"] | "not-requested";
    freshness: LiveResolvedSemanticFrame["values"][number]["freshness"] | "unknown";
    mappingStatus: string | null;
    limitations: readonly string[];
    shape: "scalar" | "array" | "missing" | "invalid";
    aligned: boolean | null;
  }[];
}
export interface RaceEventDetectorDescriptor<S = unknown> {
  family: RaceEngineerEventFamily;
  source: (typeof RACE_ENGINEER_EVENT_SOURCES)[string][number];
  requiredSemanticIds?: readonly string[];
  requiredGroups: readonly string[];
  implementationStatus: RaceEngineerImplementationStatus;
  accParity?: CapabilityState;
  accReasonCode?: string;
  createState: () => S;
  detect: RaceEventDetectFunction<S>;
}

const noEvents: RaceEventDetectFunction<PreviousValueState> = () => null;

const descriptor = (
  family: RaceEngineerEventFamily,
  detect: RaceEventDetectFunction<PreviousValueState>,
  accParity: CapabilityState = "partial",
  accReasonCode = accParity === "partial" ? "partial-semantic-coverage" : undefined,
  implementationStatus: RaceEngineerImplementationStatus = "implemented",
): RaceEventDetectorDescriptor<PreviousValueState> => ({
  family,
  source: RACE_ENGINEER_EVENT_SOURCES[family]![0]!,
  requiredGroups: RACE_ENGINEER_EVENT_GROUPS[family],
  implementationStatus,
  ...(accParity ? { accParity } : {}),
  ...(accReasonCode ? { accReasonCode } : {}),
  createState: createPreviousValueState,
  detect,
});
const unavailable = (family: RaceEngineerEventFamily, detect: RaceEventDetectFunction<PreviousValueState>) =>
  descriptor(family, detect, "unavailable", "no-source-backed-semantic-branch", "detector-not-implemented");

export const RACE_EVENT_DETECTORS = [
  descriptor("Position", familyTrigger("Position")),
  descriptor("LapCounter", familyTrigger("LapCounter")),
  descriptor("Timings", familyTrigger("Timings")),
  descriptor("LapTimes", familyTrigger("LapTimes")),
  descriptor("Opponents", familyTrigger("Opponents")),
  descriptor("Penalties", familyTrigger("Penalties")),
  descriptor("PitStops", familyTrigger("PitStops")),
  descriptor("Fuel", familyTrigger("Fuel")),
  unavailable("Battery", noEvents),
  unavailable("WatchedOpponents", noEvents),
  descriptor("Strategy", familyTrigger("Strategy")),
  descriptor("RaceTime", familyTrigger("RaceTime")),
  descriptor("TyreMonitor", familyTrigger("TyreMonitor")),
  descriptor("EngineMonitor", familyTrigger("EngineMonitor")),
  descriptor("DamageReporting", familyTrigger("DamageReporting")),
  descriptor("PushNow", familyTrigger("PushNow")),
  descriptor("FlagsMonitor", familyTrigger("FlagsMonitor")),
  descriptor("ConditionsMonitor", familyTrigger("ConditionsMonitor"), "active"),
  descriptor("OvertakingAidsMonitor", familyTrigger("OvertakingAidsMonitor")),
  descriptor("FrozenOrderMonitor", familyTrigger("FrozenOrderMonitor")),
  unavailable("Ratings", noEvents),
  descriptor("MulticlassWarnings", familyTrigger("MulticlassWarnings")),
  descriptor("DriverSwaps", familyTrigger("DriverSwaps")),
  descriptor("SessionEndMessages", familyTrigger("SessionEndMessages")),
  descriptor("Spotter", familyTrigger("Spotter"), "active"),
] as const satisfies readonly RaceEventDetectorDescriptor<PreviousValueState>[];

if (new Set(RACE_EVENT_DETECTORS.map(({ family }) => family)).size !== 25 ||
    RACE_EVENT_DETECTORS.some(({ family }, index) => family !== [...RACE_ENGINEER_AUTOMATIC_EVENTS, "Spotter"][index])) {
  throw new Error("Race event detector membership mismatch");
}

const sessionTime = (frame: LiveResolvedSemanticFrame): number =>
  "milliseconds" in frame.observedAt ? frame.observedAt.milliseconds : Number(frame.observedAt.nanoseconds / 1_000_000n);
const normalize = (result: RaceEventResultV1): readonly RaceEventDraftV1[] =>
  result === null ? [] : "eventKey" in result ? [result] : result;
const dependencyShape = (value: LiveResolvedSemanticFrame["values"][number] | undefined): "scalar" | "array" | "missing" | "invalid" => {
  if (!value || value.state !== "ok" || value.value === null || value.value === undefined) return "missing";
  if (Array.isArray(value.value)) return value.value.every((item) => item === null || typeof item === "number" || typeof item === "string" || typeof item === "boolean") ? "array" : "invalid";
  return typeof value.value === "number" || typeof value.value === "string" || typeof value.value === "boolean" ? "scalar" : "invalid";
};
const reasonRank: readonly string[] = ["release-gate", "detector-not-implemented", "renderer-unavailable", "no-game-branch", "persisted-source-not-captured", "source-unavailable", "missing-executable-catalog-link", "semantic-not-projected", "error", "not-applicable", "invalid", "missing", "stale", "freshness-unknown", "semantic-shape-invalid", "semantic-array-misaligned"];
const chooseReason = (reasons: readonly string[]): string => [...reasons].sort((a, b) => {
  const left = reasonRank.indexOf(a);
  const right = reasonRank.indexOf(b);
  return (left < 0 ? 999 : left) - (right < 0 ? 999 : right);
})[0] ?? "semantic-not-projected";
interface FamilyGate { ids: readonly string[]; any: boolean }
const gateCache = new Map<string, FamilyGate>();
const familyGate = (gameId: GameId, family: RaceEngineerEventFamily): FamilyGate => {
  const key = `${gameId}/${family}`;
  const cached = gateCache.get(key);
  if (cached !== undefined) return cached;
  const ids = new Set<string>();
  let any = false;
  for (const handler of supportedHandlers(gameId, family).frame) {
    for (const id of handler.requires) ids.add(id);
    for (const id of handler.readiness) ids.add(id);
    any ||= handler.gate === "any";
  }
  const gate = { ids: [...ids], any };
  gateCache.set(key, gate);
  return gate;
};
const gateOf = (descriptor: RaceEventDetectorDescriptor<any>, gameId: GameId): FamilyGate =>
  descriptor.requiredSemanticIds ? { ids: descriptor.requiredSemanticIds, any: false } : familyGate(gameId, descriptor.family);
const radarSourceIds = (gameId: GameId, family: RaceEngineerEventFamily): readonly string[] | null =>
  supportedHandlers(gameId, family).radar.length || supportedHandlers(gameId, family).frame.some((handler) => handler.source === "radar")
    ? SOURCE_IDS.radar[gameId]
    : null;
export function gameRequirements(
  descriptor: RaceEventDetectorDescriptor<any>,
  gameId: GameId,
): readonly string[] {
  return gateOf(descriptor, gameId).ids;
}
const idIndexes = new WeakMap<readonly string[], ReadonlyMap<string, number>>();
/** Every frame of a stream shares one id list, so its lookup is built once. */
const indexOfIds = (ids: readonly string[]): ReadonlyMap<string, number> => {
  let index = idIndexes.get(ids);
  if (!index) {
    index = new Map(ids.map((id, position) => [id, position]));
    idIndexes.set(ids, index);
  }
  return index;
};
export function evaluateRaceEngineerAvailability(
  descriptor: RaceEventDetectorDescriptor<any>,
  frame: LiveResolvedSemanticFrame,
  gameId: GameId = frame.simulator,
): RaceEngineerSystemEvaluation {
  const gate = gateOf(descriptor, gameId);
  let required = gate.ids;
  let anyOf = gate.any;
  if (!required.length && descriptor.family === "Spotter" && descriptor.requiredSemanticIds === undefined) {
    const radar = radarSourceIds(gameId, descriptor.family);
    if (radar && radar.length > 0) {
      required = radar;
      anyOf = true;
    }
  }
  if (descriptor.implementationStatus !== "implemented") return { lifecycle: "unavailable", reasonCode: descriptor.implementationStatus, dependencies: [] };
  if (descriptor.accParity === "unavailable") return { lifecycle: "unavailable", reasonCode: "source-unavailable", dependencies: [] };
  if (!required.length) return { lifecycle: "unavailable", reasonCode: "semantic-not-projected", dependencies: [] };
  const idIndex = indexOfIds(frame.ids);
  const valueOf = (semanticId: string) => {
    const index = idIndex.get(semanticId);
    return index === undefined ? undefined : frame.values[index];
  };
  const dependencies = required.map((semanticId) => {
    const value = valueOf(semanticId);
    const shape = dependencyShape(value);
    const state: RaceEngineerSystemEvaluation["dependencies"][number]["state"] = value?.state ?? "not-requested";
    const freshness: RaceEngineerSystemEvaluation["dependencies"][number]["freshness"] = value?.freshness ?? "unknown";
    const aligned = shape === "array" ? (Array.isArray(value?.value) && (descriptor.family === "DamageReporting" ? value.value.length === 4 : value.value.length <= 64)) : null;
    return { semanticId, state, freshness, mappingStatus: value?.mappingStatus ?? null, limitations: value?.limitations ?? [], shape, aligned };
  });
  const arrayLengths = dependencies.filter((dependency) => dependency.shape === "array").map((dependency) => {
    const value = valueOf(dependency.semanticId)?.value;
    return Array.isArray(value) ? value.length : null;
  }).filter((length): length is number => length !== null);
  const alignedArrays = descriptor.family === "DamageReporting" || arrayLengths.length < 2 || new Set(arrayLengths).size === 1;
  const normalizedDependencies = alignedArrays ? dependencies : dependencies.map((dependency) => dependency.shape === "array" ? { ...dependency, aligned: false } : dependency);
  const reasons = normalizedDependencies.flatMap((dependency) => {
    if (dependency.state === "not-requested") return ["semantic-not-projected"];
    if (dependency.state !== "ok") return [dependency.state === "error" ? "error" : dependency.state];
    if (dependency.freshness !== "fresh") return [dependency.freshness === "unknown" ? "freshness-unknown" : "stale"];
    if (dependency.shape === "invalid" || dependency.shape === "missing") return ["semantic-shape-invalid"];
    if (dependency.aligned === false) return ["semantic-array-misaligned"];
    return [];
  });
  if (anyOf && normalizedDependencies.some((dependency) =>
    dependency.state === "ok" && dependency.freshness === "fresh" && dependency.shape !== "invalid" && dependency.shape !== "missing" && dependency.aligned !== false)) {
    return { lifecycle: "ready", reasonCode: "ready", dependencies: normalizedDependencies };
  }
  return { lifecycle: reasons.length ? "unavailable" : "ready", reasonCode: reasons.length ? chooseReason(reasons) : "ready", dependencies: normalizedDependencies };
}
const capabilityMap = (gameId: GameId, observed?: ReadonlyMap<string, boolean>, _allowUnsupportedGame = false): Record<RaceEngineerEventFamily, RaceEngineerCapability> =>
  Object.fromEntries(RACE_EVENT_DETECTORS.map((item) => {
    const { ids: required, any: anyOf } = gateOf(item, gameId);
    const radar = radarSourceIds(gameId, item.family);
    if (item.implementationStatus !== "implemented") {
      return [item.family, { state: "unavailable", reasonCode: item.implementationStatus === "detector-not-implemented" ? "detector-not-implemented" : item.implementationStatus }];
    }
    if (item.accParity === "unavailable") {
      return [item.family, { state: "unavailable", reasonCode: "source-unavailable" }];
    }
    if (!required.length && !radar) return [item.family, { state: "unavailable", reasonCode: "semantic-not-projected" }];
    if (observed) {
      const gatePasses = required.length > 0 && (anyOf ? required.some((id) => observed.get(id) === true) : required.every((id) => observed.get(id) === true));
      const radarPasses = radar !== null && radar.some((id) => observed.get(id) === true);
      if (!gatePasses && !radarPasses) return [item.family, { state: "unavailable", reasonCode: "semantic-not-projected" }];
    }
    return [item.family, { state: "active", reasonCode: observed ? undefined : "semantic-not-projected" }];
  })) as Record<RaceEngineerEventFamily, RaceEngineerCapability>;
type RaceEngineerCapabilities = Record<RaceEngineerEventFamily, RaceEngineerCapability>;
export const POLICY_SETTLED_FAMILIES: ReadonlySet<RaceEngineerEventFamily> = new Set(["FlagsMonitor", "DamageReporting"]);
export class RaceEventDetector {
  private readonly options: RaceEventDetectorOptions;
  private readonly states = new Map<RaceEngineerEventFamily, PreviousValueState>(
    RACE_EVENT_DETECTORS.map((item) => [item.family, item.createState()]),
  );
  private readonly observed = new Map<string, boolean>();
  private readonly ready = new Map<RaceEngineerEventFamily, boolean>();
  private observedVersion = 0;
  private capabilityCache: { gameId: GameId; version: number; value: RaceEngineerCapabilities } | null = null;
  private slotIds: readonly string[] | null = null;
  private slots: Readonly<Record<string, number>> = {};
  private streamKey = "";
  private observedGameId: GameId | null = null;
  private timelineEpoch = 0;
  private flagSectorScope: FlagSectorScope = "all";
  private tireThresholds: WheelTireThresholds | null = null;
  private trackCorridor: TrackCorridorIndex | null = null;
  private pitLane: readonly Point[] | null = null;
  constructor(options: RaceEventDetectorOptions = {}) { this.options = options; }
  setFlagSectorScope(scope: FlagSectorScope): void {
    this.flagSectorScope = scope;
  }

  /** Front left, front right, rear left, rear right. Without them worn tires are never called. */
  setTireThresholds(thresholds: WheelTireThresholds): void {
    this.tireThresholds = thresholds;
  }

  /** Without edges nothing that depends on them is called. */
  setTrackCorridor(corridor: TrackEdges & { pitLane?: readonly Point[] | null } | null): void {
    this.pitLane = corridor?.pitLane && corridor.pitLane.length > 1 ? corridor.pitLane : null;
    this.trackCorridor = corridor && TrackCorridorIndex.build(corridor.leftEdge, corridor.rightEdge);
  }

  private addOutsideTrack(frame: RaceEventFrame, context: RaceEventContextV1): void {
    const x = frame.ok("motion.position-x");
    const z = frame.ok("motion.position-z");
    if (!this.trackCorridor || typeof x !== "number" || typeof z !== "number") return;
    const outsideTrackM = this.trackCorridor.distanceOutside(x, z);
    if (outsideTrackM === null) return;
    context.outsideTrackM = outsideTrackM;
    if (this.pitLane && outsideTrackM > 0) context.pitLane = isNearPitLane(this.pitLane, x, z) ? "near" : "clear";
  }

  private liveContext(frame: RaceEventFrame, distanceToPitEntryM?: number, gapTrend?: LiveGapTrendData | null, radar?: LiveRadarData | null, spotter?: SpotterObservationV1 | null, screenPenalties?: readonly ScreenPenaltyReading[], screenTotalLaps?: number): RaceEventContextV1 {
    const context = frame.context();
    if (this.flagSectorScope !== "all") Object.assign(context, { flagSectorScope: this.flagSectorScope });
    if (this.tireThresholds) context.tireThresholds = this.tireThresholds;
    if (Number.isFinite(distanceToPitEntryM)) context.distanceToPitEntryM = distanceToPitEntryM;
    if (gapTrend) context.gapTrend = gapTrend;
    if (radar) context.radar = radar;
    if (spotter) context.spotter = spotter;
    if (screenPenalties?.length) context.screenPenalties = screenPenalties;
    if (screenTotalLaps !== undefined) context.screenTotalLaps = screenTotalLaps;
    this.addOutsideTrack(frame, context);
    return context;
  }

  private startStream(key: string): void {
    this.streamKey = key;
    this.timelineEpoch += 1;
    this.observed.clear();
    this.observedVersion += 1;
    this.ready.clear();
    for (const item of RACE_EVENT_DETECTORS) this.states.set(item.family, item.createState());
  }

  private observeFreshness(source: LiveResolvedSemanticFrame): void {
    for (let index = 0; index < source.ids.length; index += 1) {
      const value = source.values[index];
      const fresh = value?.state === "ok" && value.freshness === "fresh";
      const id = source.ids[index]!;
      if (this.observed.get(id) === fresh) continue;
      this.observed.set(id, fresh);
      this.observedVersion += 1;
    }
  }

  private draftsFor(
    item: RaceEventDetectorDescriptor<PreviousValueState>,
    active: boolean,
    input: Parameters<RaceEventDetectFunction<PreviousValueState>>[0],
    lifecycle: { rearmed: RaceEngineerEventFamily[]; stale: RaceEngineerEventFamily[] },
  ): readonly RaceEventDraftV1[] {
    const wasReady = this.ready.get(item.family) === true;
    // Fuel can be short before it can first be measured.
    const firstFuelReading = item.family === "Strategy" && !this.ready.has(item.family);
    if (!active) {
      if (wasReady) {
        this.states.set(item.family, item.createState());
        this.ready.set(item.family, false);
      }
      lifecycle.stale.push(item.family);
      return [];
    }
    if (!wasReady) {
      this.states.set(item.family, item.createState());
      this.ready.set(item.family, true);
      lifecycle.rearmed.push(item.family);
    }
    const drafts = normalize(item.detect(input, this.states.get(item.family)!));
    return wasReady || firstFuelReading || item.family === "DamageReporting" ? drafts : [];
  }

  detect(source: LiveResolvedSemanticFrame, distanceToPitEntryM?: number, gapTrend?: LiveGapTrendData | null, radar?: LiveRadarData | null, spotter?: SpotterObservationV1 | null, screenPenalties?: readonly ScreenPenaltyReading[], screenTotalLaps?: number): RaceEventBatchV1 {
    const key = `${source.simulator}/${source.sessionId ?? ""}/${source.streamId}`;
    if (key !== this.streamKey) this.startStream(key);
    this.observedGameId = source.simulator;
    this.observeFreshness(source);
    const frame = new RaceEventFrame(source, this.slotsFor(source.ids));
    const context = this.liveContext(frame, distanceToPitEntryM, gapTrend, radar, spotter, screenPenalties, screenTotalLaps);
    const now = sessionTime(source);
    const caps = this.currentCapabilities(source.simulator);
    const sessionId = String(source.sessionId ?? "");
    const events: RaceEventV1[] = [];
    const lifecycle: { rearmed: RaceEngineerEventFamily[]; stale: RaceEngineerEventFamily[] } = { rearmed: [], stale: [] };
    let numbered = 0;
    for (const item of RACE_EVENT_DETECTORS) {
      const raw = POLICY_SETTLED_FAMILIES.has(item.family);
      for (const draft of this.draftsFor(item, caps[item.family].state === "active", { frame, context, sessionTimeMs: now }, lifecycle)) {
        events.push({
          ...draft,
          family: item.family,
          eventId: `${source.streamId}/${this.timelineEpoch}/${source.sequence}/${item.family}/${draft.eventKey}/${raw ? events.length : numbered++}`,
          sessionId,
          timelineEpoch: this.timelineEpoch,
          sourceSequence: source.sequence,
          sessionTimeMs: now,
          source: RACE_ENGINEER_EVENT_SOURCES[item.family]![0]!,
        });
      }
    }
    return {
      streamId: source.streamId,
      sessionId,
      timelineEpoch: this.timelineEpoch,
      sourceSequence: source.sequence,
      sessionTimeMs: now,
      context,
      events,
      semanticFrame: source,
      lifecycle,
    };
  }

  reset(): void {
    this.streamKey = "";
    this.observed.clear();
    this.observedVersion += 1;
    this.ready.clear();
    this.observedGameId = null;
    for (const item of RACE_EVENT_DETECTORS) this.states.set(item.family, item.createState());
  }
  capabilities(gameId: GameId): RaceEngineerCapabilities {
    return capabilityMap(gameId, this.observedGameId === gameId ? this.observed : undefined, this.options.allowUnsupportedGame);
  }
  private currentCapabilities(gameId: GameId): RaceEngineerCapabilities {
    const cached = this.capabilityCache;
    if (cached !== null && cached.gameId === gameId && cached.version === this.observedVersion) return cached.value;
    const value = capabilityMap(gameId, this.observed, this.options.allowUnsupportedGame);
    this.capabilityCache = { gameId, version: this.observedVersion, value };
    return value;
  }
  private slotsFor(ids: readonly string[]): Readonly<Record<string, number>> {
    const cached = this.slotIds;
    if (cached !== ids) {
      let same = cached !== null && cached.length === ids.length;
      for (let index = 0; same && index < ids.length; index += 1) same = cached![index] === ids[index];
      if (!same) this.slots = buildSemanticSlots(ids);
      this.slotIds = ids;
    }
    return this.slots;
  }
}
export const capabilities = (gameId: GameId): Record<RaceEngineerEventFamily, RaceEngineerCapability> => capabilityMap(gameId);

