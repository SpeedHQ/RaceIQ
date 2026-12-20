import type { TelemetryVariableId } from "../catalog/generated/telemetry-catalog.types";

export const RACE_ENGINEER_REFERENCE = {
  host: "gitlab.com",
  project: "mr_belowski/CrewChiefV4",
  commit: "97dc39c219b94de1099242fb8a5958869083603c",
} as const;

export type RaceEngineerSourceRef = {
  host: typeof RACE_ENGINEER_REFERENCE.host;
  project: typeof RACE_ENGINEER_REFERENCE.project;
  commit: typeof RACE_ENGINEER_REFERENCE.commit;
  path: string;
  symbols: readonly string[];
};

export type RaceIQSourceRef = {
  path: string;
  symbols: readonly string[];
};

export type RaceEngineerCoverageState =
  | {
      kind: "mapped";
      semanticId: TelemetryVariableId;
      parity: "reference-native" | "source-equivalent";
      referenceSources: readonly RaceEngineerSourceRef[];
      raceIqSources: readonly RaceIQSourceRef[];
    }
  | {
      kind: "source-unavailable";
      reasonCode: string;
      reason: string;
      referenceSources: readonly RaceEngineerSourceRef[];
      raceIqEvidence?: readonly RaceIQSourceRef[];
    }
  | {
      kind: "not-applicable";
      reasonCode: string;
      reason: string;
      referenceSources?: readonly RaceEngineerSourceRef[];
      raceIqEvidence?: readonly RaceIQSourceRef[];
    };

const ids = <const T extends readonly TelemetryVariableId[]>(...values: T) => values;

export const RACE_ENGINEER_SEMANTIC_GROUPS = {
  SESSION_TIMING: ids(
    "session.session-type", "session.session-state", "session.phase", "session.session-flags", "session.is-spectating",
    "timing.session-time-remain", "timing.session-time-total", "session.laps-remaining", "timing.lap-number",
    "timing.last-completed-lap-number", "timing.lap-fraction", "timing.current-lap-valid", "timing.last-lap",
    "timing.predicted-lap-time", "timing.sector.current-index", "timing.track-length", "timing.total-laps", "race.race-position",
    "timing.session-time-left-ms", "race.is-timed-race", "race.is-race-on", "timing.is-last-lap",
    "race.player-class-position", "race.race-start-at", "session.game-phase", "race.result-status", "race.finish-status",
  ),
  OPPONENT: ids(
    "identity.player-car-class-id", "race.competitor.car-index", "race.competitor.driver-id", "race.competitor.driver-name", "race.competitor.car-class-id",
    "race.competitor.car-class-name", "race.competitor.class-position", "race.competitor.position", "race.competitor.laps-complete",
    "race.competitor.pit-status", "race.competitor.connected", "race.competitor.track-location", "race.competitor.track-surface-material",
    "timing.competitor.current-lap-number", "timing.competitor.current-lap-time", "timing.competitor.last-lap-time",
    "timing.competitor.last-lap-valid", "timing.competitor.best-lap-time", "timing.competitor.lap-fraction",
    "timing.competitor.gap-to-ahead", "timing.competitor.gap-to-leader", "timing.sector.competitor-last.s1",
    "timing.gap-ahead-ms", "timing.gap-behind-ms", "timing.gap.car-ahead", "timing.gap.car-behind",
    "timing.sector.competitor-last.s2", "timing.sector.competitor-last.s3",
  ),
  FLAGS_PENALTIES: ids(
    "race.flag-status", "race.safety-car-status", "session.session-flags", "race.incident-flags", "race.session-summary.caution-flags",
    "race.penalties", "race.player-incident-count", "race.driver-incident-count", "race.team-incident-count",
    "race.penalty-code", "race.primary-flag", "race.yellow-flag-state", "race.sector-flags",
  ),
  SPATIAL_SPOTTER: ids(
    "identity.player-car-index", "identity.player-track-surface", "identity.car-left-right", "motion.position-x", "motion.position-y",
    "motion.position-z", "motion.velocity-x", "motion.velocity-y", "motion.velocity-z", "motion.speed", "motion.yaw",
    "motion.competitor.position-x", "motion.competitor.position-y", "motion.competitor.position-z", "motion.competitor.velocity-x",
    "motion.competitor.velocity-y", "motion.competitor.velocity-z", "motion.competitor.speed", "race.competitor.connected",
    "race.competitor.pit-status", "session.is-spectating",
  ),
  PITS_STRATEGY: ids(
    "race.pit-status", "race.on-pit-road", "race.player-car-in-pit-stall", "race.pit-speed-limit", "race.pits-open", "race.pitstop-active",
    "race.pit-lane-timer-active", "race.pit-stall-lap-fraction", "race.pit-service.status", "race.pit-service.flags",
    "race.pit-service.fuel-add-amount", "race.pit-service.mandatory-repair-time-remaining", "race.pit-service.optional-repair-time-remaining",
    "race.pit-service.tire-compound", "race.pit-service.tire-pressure", "timing.pit-stop-window-ideal-lap",
    "timing.pit-stop-window-latest-lap", "timing.pit-lane-time-in-lane-in-ms", "session.configuration.enforce-tire-compound-change",
  ),
  ENERGY: ids(
    "fuel.remaining-volume", "fuel.fuel-percent", "fuel.fuel-capacity", "fuel.fuel-per-lap", "fuel.fuel-liters-used", "fuel.laps-remaining",
    "fuel.ers-store-energy", "fuel.ers-deployed", "fuel.ers-harvested", "fuel.ers-deploy-mode", "engine.battery-voltage",
    "engine.battery-state-of-charge",
  ),
  TYRES_BRAKES: ids(
    "tires.tire-compound", "tires.tire-compound-code", "tires.tire-compound-name", "tires.tire-wear", "tires.tyre-age", "tires.tire-pressure",
    "tire.temperature.core", "tire.temperature.carcass.left", "tire.temperature.carcass.middle", "tire.temperature.carcass.right",
    "tire.temperature.surface.inner", "tire.temperature.surface.middle",
    "tire.temperature.surface.outer", "tire.temperature.surface.representative", "brakes.brake-temp", "damage.brake-pad-wear", "damage.brake-disc-life", "tires.tire-sets-available",
    "tires.tire-sets-used", "tires.competitor.age", "tires.competitor.compound",
  ),
  DAMAGE_ENGINE: ids(
    "damage.engine-damage", "damage.brakes-damage", "damage.suspension-damage", "damage.aero-damage", "damage.front-left-wing-damage", "damage.front-right-wing-damage", "damage.rear-wing-damage",
    "damage.floor-damage", "damage.diffuser-damage", "damage.sidepod-damage", "damage.car-damage-front", "damage.car-damage-rear",
    "damage.car-damage-left", "damage.car-damage-right", "damage.car-damage-centre", "damage.tyres-damage", "damage.drs-fault", "damage.ers-fault",
    "engine.engine-blown", "engine.engine-seized", "inputs.gear-box-damage", "tires.wheel-flat", "tires.wheel-detached",
    "engine.engine-warnings", "race.pit-service.mandatory-repair-time-remaining", "race.pit-service.optional-repair-time-remaining",
    "engine.current-engine-rpm", "engine.coolant-temperature", "engine.oil-temperature", "engine.oil-pressure", "engine.engine-temperature", "engine.exhaust-temp-c",
  ),
  CONDITIONS: ids("weather.air-temp", "weather.track-temp", "weather.track-wetness", "weather.weather-type", "weather.rain-intensity", "weather.rain-intensity-code", "weather.rain-percent", "weather.wind-speed", "weather.wind-direction", "weather.track-grip-status"),
  OVERTAKING_AIDS: ids("aero.drs-available", "aero.drs-active", "aero.drs-zone-approaching", "timing.drs-activation-distance", "race.player.push-to-pass-active", "race.player.push-to-pass-count"),
  DRIVER_TEAM_RATINGS: ids("identity.player-driver-id", "race.competitor.team-id", "race.competitor.team-name", "race.competitor.rating", "race.competitor.license-level", "race.competitor.license-name", "race.competitor.driver-incident-count", "race.competitor.team-incident-count", "session.driver-change-rule-set", "session.driver-change.drivers-used"),
} as const;

export const RACE_ENGINEER_AUTOMATIC_EVENTS = [
  "Position", "LapCounter", "Timings", "LapTimes", "Opponents", "Penalties", "PitStops", "Fuel", "Battery", "WatchedOpponents",
  "Strategy", "RaceTime", "TyreMonitor", "EngineMonitor", "DamageReporting", "PushNow", "FlagsMonitor", "ConditionsMonitor",
  "OvertakingAidsMonitor", "FrozenOrderMonitor", "Ratings", "MulticlassWarnings", "DriverSwaps", "SessionEndMessages",
] as const;

export type RaceEngineerAutomaticEvent = (typeof RACE_ENGINEER_AUTOMATIC_EVENTS)[number];
export type RaceEngineerEventFamily = RaceEngineerAutomaticEvent | "Spotter";
export const RACE_ENGINEER_CALLOUT_SEMANTIC_IDS = Object.freeze(
  [...new Set(Object.values(RACE_ENGINEER_SEMANTIC_GROUPS).flat())],
) as readonly TelemetryVariableId[];
export const RACE_ENGINEER_EVENT_GROUPS = {
  Spotter: ["SESSION_TIMING", "OPPONENT", "SPATIAL_SPOTTER", "PITS_STRATEGY"],
  Position: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "SPATIAL_SPOTTER"],
  LapCounter: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "ENERGY", "CONDITIONS"],
  Timings: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "CONDITIONS", "TYRES_BRAKES"],
  LapTimes: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "CONDITIONS", "TYRES_BRAKES"],
  Opponents: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "CONDITIONS", "TYRES_BRAKES"],
  Penalties: ["SESSION_TIMING", "FLAGS_PENALTIES", "PITS_STRATEGY", "SPATIAL_SPOTTER"],
  PitStops: ["SESSION_TIMING", "FLAGS_PENALTIES", "PITS_STRATEGY", "ENERGY", "TYRES_BRAKES"],
  Fuel: ["SESSION_TIMING", "ENERGY", "PITS_STRATEGY", "CONDITIONS", "SPATIAL_SPOTTER"],
  Battery: ["SESSION_TIMING", "ENERGY", "PITS_STRATEGY", "CONDITIONS", "SPATIAL_SPOTTER"],
  WatchedOpponents: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "CONDITIONS", "TYRES_BRAKES"],
  Strategy: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "ENERGY", "TYRES_BRAKES", "CONDITIONS", "OVERTAKING_AIDS", "SPATIAL_SPOTTER"],
  PushNow: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "ENERGY", "TYRES_BRAKES", "CONDITIONS", "OVERTAKING_AIDS", "SPATIAL_SPOTTER"],
  RaceTime: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "ENERGY"],
  TyreMonitor: ["SESSION_TIMING", "TYRES_BRAKES", "PITS_STRATEGY", "SPATIAL_SPOTTER"],
  EngineMonitor: ["SESSION_TIMING", "DAMAGE_ENGINE", "PITS_STRATEGY", "SPATIAL_SPOTTER"],
  DamageReporting: ["SESSION_TIMING", "DAMAGE_ENGINE", "PITS_STRATEGY", "SPATIAL_SPOTTER"],
  FlagsMonitor: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "SPATIAL_SPOTTER"],
  ConditionsMonitor: ["SESSION_TIMING", "CONDITIONS"],
  OvertakingAidsMonitor: ["SESSION_TIMING", "OPPONENT", "PITS_STRATEGY", "OVERTAKING_AIDS"],
  FrozenOrderMonitor: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "PITS_STRATEGY", "SPATIAL_SPOTTER"],
  Ratings: ["SESSION_TIMING", "OPPONENT", "FLAGS_PENALTIES", "DRIVER_TEAM_RATINGS"],
  MulticlassWarnings: ["SESSION_TIMING", "OPPONENT", "PITS_STRATEGY", "SPATIAL_SPOTTER"],
  DriverSwaps: ["SESSION_TIMING", "PITS_STRATEGY", "DRIVER_TEAM_RATINGS"],
  SessionEndMessages: ["SESSION_TIMING"],
} as const;

export const RACE_ENGINEER_EVENT_SOURCES: Record<string, readonly RaceEngineerSourceRef[]> = Object.fromEntries(
  ["event-factory", ...RACE_ENGINEER_AUTOMATIC_EVENTS].map((family) => {
    const isFactory = family === "event-factory";
    return [family, [{
      host: RACE_ENGINEER_REFERENCE.host,
      project: RACE_ENGINEER_REFERENCE.project,
      commit: RACE_ENGINEER_REFERENCE.commit,
      path: isFactory ? "CrewChiefV4/CrewChief.cs" : `CrewChiefV4/Events/${family}.cs`,
      symbols: [isFactory ? "createListOfAllEvents" : family === "SessionEndMessages" ? "trigger" : "triggerInternal"],
    }]];
  }),
);
RACE_ENGINEER_EVENT_SOURCES.Spotter = [{
  host: RACE_ENGINEER_REFERENCE.host,
  project: RACE_ENGINEER_REFERENCE.project,
  commit: RACE_ENGINEER_REFERENCE.commit,
  path: "CrewChiefV4/Events/Spotter.cs",
  symbols: ["trigger"],
}];
