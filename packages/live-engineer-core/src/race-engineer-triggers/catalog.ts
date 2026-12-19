import type { GameId } from "@raceiq/shared/games/ids";
import damageCallouts from "@raceiq/live-engineer-core/contracts/damage-callouts.json";
import {
  RACE_ENGINEER_AUTOMATIC_EVENTS,
  RACE_ENGINEER_EVENT_GROUPS,
  RACE_ENGINEER_EVENT_SOURCES,
  RACE_ENGINEER_SEMANTIC_GROUPS,
  type RaceEngineerEventFamily,
} from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { LiveResolvedSemanticFrame } from "@raceiq/telemetry-core/telemetry/live/semantic-frame";
import type {
  RaceEngineerTriggerBatchV1,
  RaceEngineerTriggerDraftV1,
  RaceEngineerTriggerEventV1,
  RaceEngineerTriggerFunction,
  RaceEngineerTriggerResultV1,
} from "./contracts";
import { createPreviousValueState, type PreviousValueState } from "./common";
import { triggerTyreMonitor, triggerEngineMonitor, triggerDamageReporting } from "./player/car-health-triggers";
import { triggerConditionsMonitor } from "./player/conditions-triggers";
import { triggerFlagsMonitor, triggerOvertakingAidsMonitor, triggerPenalties } from "./player/race-control-triggers";
import { RaceEngineerTriggerFrame, buildSemanticSlots } from "./frame";
import { triggerLapCounter, triggerPosition, triggerRaceTime, triggerSessionEndMessages } from "./player/session-triggers";
import { triggerLapTimes } from "./player/lap-times-triggers";
import { triggerSpotter } from "./opponents/spotter-triggers";
import { triggerBattery, triggerFuel, triggerPitStops, triggerPushNow, triggerStrategy } from "./player/strategy-triggers";
import { triggerTimings } from "./opponents/timings-triggers";
import { triggerDriverSwaps, triggerMulticlassWarnings, triggerOpponents } from "./opponents/opponent-laps-triggers";
import { triggerFrozenOrderMonitor, triggerRatings, triggerWatchedOpponents } from "./opponents/unsourced-triggers";

export type RaceEngineerRequiredSemanticId = (typeof RACE_ENGINEER_SEMANTIC_GROUPS)[keyof typeof RACE_ENGINEER_SEMANTIC_GROUPS][number];
export type CapabilityState = "active" | "partial" | "unavailable";
export type RaceEngineerImplementationStatus = "implemented" | "detector-not-implemented" | "renderer-unavailable" | "no-game-branch";
export interface RaceEngineerCapability { state: CapabilityState; reasonCode?: string }
export interface RaceEngineerTriggerCatalogOptions { allowUnsupportedGame?: boolean }
export interface RaceEngineerSystemEvaluation {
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
export interface RaceEngineerTriggerDescriptor<S = unknown> {
  family: RaceEngineerEventFamily;
  source: (typeof RACE_ENGINEER_EVENT_SOURCES)[string][number];
  requiredSemanticIds: readonly RaceEngineerRequiredSemanticId[];
  requiredGroups: readonly string[];
  implementationStatus: RaceEngineerImplementationStatus;
  requiredSemanticIdsByGame?: Partial<Record<GameId, readonly string[] | null>>;
  accParity?: CapabilityState;
  accReasonCode?: string;
  createState: () => S;
  trigger: RaceEngineerTriggerFunction<S>;
}

const descriptor = (
  family: RaceEngineerEventFamily,
  trigger: RaceEngineerTriggerFunction<PreviousValueState>,
  requiredSemanticIds: readonly RaceEngineerRequiredSemanticId[],
  accParity: CapabilityState = "partial",
  accReasonCode = accParity === "partial" ? "partial-semantic-coverage" : undefined,
  implementationStatus: RaceEngineerImplementationStatus = "implemented",
  requiredSemanticIdsByGame?: Partial<Record<GameId, readonly string[] | null>>,
): RaceEngineerTriggerDescriptor<PreviousValueState> => ({
  family,
  source: RACE_ENGINEER_EVENT_SOURCES[family]![0]!,
  requiredSemanticIds,
  requiredGroups: RACE_ENGINEER_EVENT_GROUPS[family],
  implementationStatus,
  requiredSemanticIdsByGame,
  ...(accParity ? { accParity } : {}),
  ...(accReasonCode ? { accReasonCode } : {}),
  createState: createPreviousValueState,
  trigger,
});
const unavailable = (family: RaceEngineerEventFamily, trigger: RaceEngineerTriggerFunction<PreviousValueState>) =>
  descriptor(family, trigger, [], "unavailable", "no-source-backed-semantic-branch", "detector-not-implemented");

const NO_LMU_AMS2 = { lmu: [], ams2: [] } as const;
const implementedFor = (
  family: RaceEngineerEventFamily,
  trigger: RaceEngineerTriggerFunction<PreviousValueState>,
  games: Partial<Record<GameId, readonly string[]>>,
) => descriptor(family, trigger, [], "partial", undefined, "implemented", {
  "fm-2023": null, "f1-2025": null, acc: null, "ac-evo": null, iracing: null, ...NO_LMU_AMS2, ...games,
});
const ACC_FINISH_REQUIREMENTS = [
  "session.session-type", "race.is-race-on", "race.pit-status", "race.flag-status",
  "timing.session-time-remain", "timing.last-lap", "fuel.remaining-volume", "fuel.fuel-per-lap",
] as const;
const EVO_FINISH_REQUIREMENTS = [
  "session.session-type", "race.is-race-on", "race.pit-status", "race.flag-status", "race.is-timed-race",
  "timing.session-time-left-ms", "timing.last-lap", "timing.total-laps", "timing.lap-number", "fuel.laps-remaining",
] as const;

const damageRequirements: Partial<Record<GameId, readonly string[]>> = Object.fromEntries(
  (["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"] as const).map((game) => [
    game, [...new Set(damageCallouts.filter((signal) => signal.simulators.includes(game)).map((signal) => signal.semanticId))],
  ]),
);
export const RACE_ENGINEER_TRIGGER_CATALOG = [
  descriptor("Position", triggerPosition, ["race.race-position", "identity.player-car-class-id", "race.competitor.car-class-id"], "partial", undefined, "implemented", {
    "f1-2025": ["race.race-position", "identity.player-car-class-id", "race.competitor.car-class-id"],
    "fm-2023": ["race.race-position"],
    lmu: ["race.race-position", "race.competitor.position", "race.competitor.class-position"],
    ams2: ["race.race-position"],
  }),
  descriptor("LapCounter", triggerLapCounter, ["session.session-state"], "partial", undefined, "implemented", {
    "f1-2025": ["timing.lap-number", "timing.total-laps"],
    "fm-2023": ["timing.lap-number"],
    lmu: ["timing.lap-number"],
    ams2: ["timing.lap-number"],
    "ac-evo": ["race.pit-status", "session.session-type", "timing.is-last-lap"],
  }),
  implementedFor("Timings", triggerTimings, {
    acc: [
      "motion.speed", "session.session-type", "session.session-state", "identity.player-car-index", "race.pit-status",
      "race.competitor.car-index", "race.competitor.driver-id", "race.competitor.position",
      "race.competitor.pit-status", "race.competitor.connected", "timing.gap-ahead-ms", "timing.gap-behind-ms",
    ],
    "ac-evo": ["motion.speed", "session.session-type", "race.flag-status", "race.pit-status"],
    iracing: ["motion.speed", "session.session-type", "session.session-state", "session.session-flags", "race.on-pit-road"],
    lmu: ["motion.speed", "session.session-type", "race.on-pit-road", "timing.gap.car-ahead", "timing.gap.car-behind"],
    "f1-2025": ["motion.speed", "session.session-type", "race.safety-car-status", "race.flag-status", "race.pit-status"],
  }),
  descriptor("LapTimes", triggerLapTimes, ["timing.lap-number", "timing.last-lap", "race.pit-status"], "partial", undefined, "implemented", {
    "f1-2025": ["timing.lap-number", "timing.last-lap", "race.pit-status"],
    "fm-2023": ["timing.lap-number", "timing.last-lap"],
    iracing: ["timing.lap-number", "timing.last-lap"],
    lmu: ["timing.lap-number", "timing.last-lap"],
    ams2: ["timing.lap-number", "timing.last-lap"],
  }),
  descriptor("Opponents", triggerOpponents, ["race.competitor.car-index", "race.competitor.laps-complete"], "partial", undefined, "implemented", {
    "f1-2025": ["race.competitor.car-index", "race.competitor.laps-complete"],
    lmu: ["race.competitor.car-index", "race.competitor.laps-complete"],
    ams2: [],
  }),
  descriptor("Penalties", triggerPenalties, ["race.penalties"], "partial", undefined, "implemented", {
    "f1-2025": ["race.penalties"], acc: ["race.penalty-code"], ...NO_LMU_AMS2,
  }),
  descriptor("PitStops", triggerPitStops, ["race.pit-status"], "partial", undefined, "implemented", { "f1-2025": ["race.pit-status"], ...NO_LMU_AMS2 }),
  descriptor("Fuel", triggerFuel, ["fuel.remaining-volume", "fuel.fuel-per-lap"], "partial", undefined, "implemented", { "f1-2025": ["fuel.laps-remaining"], "fm-2023": ["fuel.laps-remaining"], lmu: null, ams2: null }),
  unavailable("Battery", triggerBattery),
  unavailable("WatchedOpponents", triggerWatchedOpponents),
  implementedFor("Strategy", triggerStrategy, { acc: ACC_FINISH_REQUIREMENTS, "ac-evo": EVO_FINISH_REQUIREMENTS }),
  implementedFor("RaceTime", triggerRaceTime, {
    acc: ["timing.session-time-remain", "race.is-race-on", "session.session-type"],
    "ac-evo": ["timing.session-time-left-ms", "race.is-timed-race", "race.is-race-on"],
  }),
  descriptor("TyreMonitor", triggerTyreMonitor, ["timing.lap-number", "timing.sector.current-index", "tire.temperature.core", "race.pit-status"], "partial", undefined, "implemented", {
    "f1-2025": ["timing.lap-number", "timing.sector.current-index", "tire.temperature.core", "race.pit-status"],
    "fm-2023": ["timing.lap-number", "tire.temperature.surface.representative"],
    lmu: ["timing.lap-number", "tire.temperature.surface.representative"],
    ams2: ["timing.lap-number", "tire.temperature.surface.representative"],
  }),
  descriptor("EngineMonitor", triggerEngineMonitor, ["engine.coolant-temperature", "race.pit-status"], "partial", undefined, "implemented", { "f1-2025": null, iracing: ["engine.coolant-temperature"], ...NO_LMU_AMS2 }),
  descriptor("DamageReporting", triggerDamageReporting, [], "partial", undefined, "implemented", damageRequirements),
  implementedFor("PushNow", triggerPushNow, { acc: ACC_FINISH_REQUIREMENTS, "ac-evo": EVO_FINISH_REQUIREMENTS }),
  descriptor("FlagsMonitor", triggerFlagsMonitor, ["race.flag-status", "race.pit-status", "session.session-state"], "partial", undefined, "implemented", {
    "f1-2025": ["race.flag-status", "race.pit-status"],
    acc: ["race.flag-status", "race.pit-status"],
    "ac-evo": ["race.flag-status", "race.pit-status"],
    iracing: ["session.session-flags"],
    lmu: ["race.primary-flag", "race.yellow-flag-state"],
    ams2: [],
  }),
  descriptor("ConditionsMonitor", triggerConditionsMonitor, ["weather.rain-intensity"], "active", undefined, "implemented", {
    "f1-2025": ["weather.weather-type"], acc: ["weather.rain-intensity-code"], lmu: ["weather.rain-intensity"], ams2: [],
  }),
  implementedFor("OvertakingAidsMonitor", triggerOvertakingAidsMonitor, {
    "ac-evo": ["aero.drs-active", "race.is-race-on", "session.session-type", "race.pit-status", "race.flag-status"],
  }),
  unavailable("FrozenOrderMonitor", triggerFrozenOrderMonitor),
  unavailable("Ratings", triggerRatings),
  descriptor("MulticlassWarnings", triggerMulticlassWarnings, [
    "identity.player-car-class-id", "motion.position-x", "motion.position-z",
    "race.competitor.car-index", "race.competitor.connected", "race.competitor.pit-status", "race.competitor.car-class-id",
    "motion.competitor.position-x", "motion.competitor.position-z",
  ], "partial", undefined, "implemented", { "f1-2025": null, ...NO_LMU_AMS2 }),
  implementedFor("DriverSwaps", triggerDriverSwaps, {
    acc: ["race.competitor.car-index", "race.competitor.driver-id", "race.competitor.connected"],
  }),
  implementedFor("SessionEndMessages", triggerSessionEndMessages, {
    acc: ["session.session-state"],
    "ac-evo": ["race.flag-status", "timing.lap-number", "session.session-type", "race.race-position"],
    iracing: ["session.session-flags", "timing.lap-number", "session.session-type", "race.race-position"],
    "f1-2025": ["race.result-status", "session.session-type", "race.race-position"],
    lmu: ["race.finish-status", "session.session-type", "race.race-position"],
    ams2: ["race.finish-status", "session.session-type", "race.race-position"],
  }),
  descriptor("Spotter", triggerSpotter, ["identity.car-left-right"], "active", undefined, "implemented", { "f1-2025": null, ...NO_LMU_AMS2 }),
] as const satisfies readonly RaceEngineerTriggerDescriptor<PreviousValueState>[];

if (new Set(RACE_ENGINEER_TRIGGER_CATALOG.map(({ family }) => family)).size !== 25 ||
    RACE_ENGINEER_TRIGGER_CATALOG.some(({ family }, index) => family !== [...RACE_ENGINEER_AUTOMATIC_EVENTS, "Spotter"][index])) {
  throw new Error("Race Engineer trigger catalog membership mismatch");
}

const sessionTime = (frame: LiveResolvedSemanticFrame): number =>
  "milliseconds" in frame.observedAt ? frame.observedAt.milliseconds : Number(frame.observedAt.nanoseconds / 1_000_000n);
const normalize = (result: RaceEngineerTriggerResultV1): readonly RaceEngineerTriggerDraftV1[] =>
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
export function gameRequirements(
  descriptor: RaceEngineerTriggerDescriptor<any>,
  gameId: GameId,
): readonly string[] {
  const gameRequirements = descriptor.requiredSemanticIdsByGame?.[gameId];
  return gameRequirements ?? descriptor.requiredSemanticIds;
}
export function evaluateRaceEngineerAvailability(
  descriptor: RaceEngineerTriggerDescriptor<any>,
  frame: LiveResolvedSemanticFrame,
  gameId: GameId = frame.simulator,
): RaceEngineerSystemEvaluation {
  const required = gameRequirements(descriptor, gameId);
  if (descriptor.implementationStatus !== "implemented") return { lifecycle: "unavailable", reasonCode: descriptor.implementationStatus, dependencies: [] };
  if (descriptor.accParity === "unavailable") return { lifecycle: "unavailable", reasonCode: "source-unavailable", dependencies: [] };
  if (!required.length) return { lifecycle: "unavailable", reasonCode: "semantic-not-projected", dependencies: [] };
  const values = new Map(frame.ids.map((id, index) => [id, frame.values[index]]));
  const dependencies = required.map((semanticId) => {
    const value = values.get(semanticId);
    const shape = dependencyShape(value);
    const state: RaceEngineerSystemEvaluation["dependencies"][number]["state"] = value?.state ?? "not-requested";
    const freshness: RaceEngineerSystemEvaluation["dependencies"][number]["freshness"] = value?.freshness ?? "unknown";
    const aligned = shape === "array" ? (Array.isArray(value?.value) && (descriptor.family === "DamageReporting" ? value.value.length === 4 : value.value.length <= 64)) : null;
    return { semanticId, state, freshness, mappingStatus: value?.mappingStatus ?? null, limitations: value?.limitations ?? [], shape, aligned };
  });
  const arrayLengths = dependencies.filter((dependency) => dependency.shape === "array").map((dependency) => {
    const value = values.get(dependency.semanticId)?.value;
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
  if (descriptor.family === "DamageReporting" && normalizedDependencies.some((dependency) =>
    dependency.state === "ok" && dependency.freshness === "fresh" && dependency.shape !== "invalid" && dependency.shape !== "missing" && dependency.aligned !== false)) {
    return { lifecycle: "ready", reasonCode: "ready", dependencies: normalizedDependencies };
  }
  return { lifecycle: reasons.length ? "unavailable" : "ready", reasonCode: reasons.length ? chooseReason(reasons) : "ready", dependencies: normalizedDependencies };
}
const capabilityMap = (gameId: GameId, observed?: ReadonlyMap<string, boolean>, _allowUnsupportedGame = false): Record<RaceEngineerEventFamily, RaceEngineerCapability> =>
  Object.fromEntries(RACE_ENGINEER_TRIGGER_CATALOG.map((item) => {
    const required = gameRequirements(item, gameId);
    if (item.implementationStatus !== "implemented") {
      return [item.family, { state: "unavailable", reasonCode: item.implementationStatus === "detector-not-implemented" ? "detector-not-implemented" : item.implementationStatus }];
    }
    if (item.accParity === "unavailable") {
      return [item.family, { state: "unavailable", reasonCode: "source-unavailable" }];
    }
    if (!required.length) return [item.family, { state: "unavailable", reasonCode: "semantic-not-projected" }];
    if (observed && (item.family === "DamageReporting" ? required.every((id) => observed.get(id) !== true) : required.some((id) => observed.get(id) !== true))) {
      return [item.family, { state: "unavailable", reasonCode: "semantic-not-projected" }];
    }
    return [item.family, { state: "active", reasonCode: observed ? undefined : "semantic-not-projected" }];
  })) as Record<RaceEngineerEventFamily, RaceEngineerCapability>;
type RaceEngineerCapabilities = Record<RaceEngineerEventFamily, RaceEngineerCapability>;
export class RaceEngineerTriggerCatalog {
  private readonly options: RaceEngineerTriggerCatalogOptions;
  private readonly states = new Map<RaceEngineerEventFamily, PreviousValueState>(
    RACE_ENGINEER_TRIGGER_CATALOG.map((item) => [item.family, item.createState()]),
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
  constructor(options: RaceEngineerTriggerCatalogOptions = {}) { this.options = options; }
  consume(source: LiveResolvedSemanticFrame, distanceToPitEntryM?: number, gapTrend?: LiveGapTrendData | null): RaceEngineerTriggerBatchV1 {
    const key = `${source.simulator}/${source.sessionId ?? ""}/${source.streamId}`;
    if (key !== this.streamKey) {
      this.streamKey = key;
      this.timelineEpoch += 1;
      this.observed.clear();
      this.observedVersion += 1;
      this.ready.clear();
      for (const item of RACE_ENGINEER_TRIGGER_CATALOG) this.states.set(item.family, item.createState());
    }
    this.observedGameId = source.simulator;
    for (let index = 0; index < source.ids.length; index += 1) {
      const value = source.values[index];
      const fresh = value?.state === "ok" && value.freshness === "fresh";
      const id = source.ids[index]!;
      if (this.observed.get(id) !== fresh) {
        this.observed.set(id, fresh);
        this.observedVersion += 1;
      }
    }
    const frame = new RaceEngineerTriggerFrame(source, this.slotsFor(source.ids));
    const context = frame.context();
    if (Number.isFinite(distanceToPitEntryM)) context.distanceToPitEntryM = distanceToPitEntryM;
    if (gapTrend) context.gapTrend = gapTrend;
    const now = sessionTime(source);
    const caps = this.currentCapabilities(source.simulator);
    const sessionId = String(source.sessionId ?? "");
    const events: RaceEngineerTriggerEventV1[] = [];
    for (const item of RACE_ENGINEER_TRIGGER_CATALOG) {
      const wasReady = this.ready.get(item.family) === true;
      if (caps[item.family].state !== "active") {
        if (wasReady) this.states.set(item.family, item.createState());
        this.ready.set(item.family, false);
        continue;
      }
      if (!wasReady) {
        this.states.set(item.family, item.createState());
        this.ready.set(item.family, true);
        normalize(item.trigger({ frame, context, sessionTimeMs: now }, this.states.get(item.family)!));
        continue;
      }
      for (const draft of normalize(item.trigger({ frame, context, sessionTimeMs: now }, this.states.get(item.family)!))) {
        events.push({
          ...draft,
          family: item.family,
          triggerId: `${source.streamId}/${this.timelineEpoch}/${source.sequence}/${item.family}/${draft.eventKey}/${events.length}`,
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
    };
  }

  reset(): void {
    this.streamKey = "";
    this.observed.clear();
    this.observedVersion += 1;
    this.ready.clear();
    this.observedGameId = null;
    for (const item of RACE_ENGINEER_TRIGGER_CATALOG) this.states.set(item.family, item.createState());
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

