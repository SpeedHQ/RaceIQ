import type { GameId } from "@raceiq/shared/games/ids";

export const LIVE_CORE_SEMANTIC_IDS = [
  "brakes.brake-temp", "engine.boost", "engine.current-engine-rpm", "engine.engine-idle-rpm", "engine.engine-max-rpm", "engine.power", "engine.torque",
  "fuel.fuel", "fuel.fuel-capacity", "identity.car-class", "identity.car-id", "identity.car-performance-index", "identity.drivetrain-type", "identity.track-id",
  "inputs.accel", "inputs.brake", "inputs.gear", "inputs.steer", "motion.acceleration-x", "motion.acceleration-z", "motion.pitch", "motion.position-x", "motion.position-z", "motion.roll", "motion.speed", "motion.yaw",
  "race.race-position", "suspension.norm-suspension-travel", "timing.best-lap", "timing.current-lap", "timing.distance-traveled", "timing.lap-number", "timing.last-lap", "tire.temperature.surface.representative", "tire.temperature.core", "tire.temperature.carcass.representative", "tires.tire-combined-slip", "tires.tire-pressure", "tires.tire-slip-angle", "tires.tire-slip-ratio", "tires.tire-wear", "tires.wheel-in-puddle-depth", "tires.wheel-on-rumble-strip", "tires.wheel-rotation-speed", "weather.air-temp", "weather.track-temp", "weather.weather-type",
] as const;

export const LIVE_GAME_SEMANTIC_IDS = {
  gt7: [],
  "fm-2023": ["tire.temperature.surface.representative"],
  raceroom: ["race.on-pit-road", "session.session-type", "timing.track-length", "timing.lap-fraction"],
  ams2: ["race.on-pit-road", "session.session-type", "timing.track-length"],
  acc: [
    "damage.brake-pad-wear", "damage.car-damage-front", "damage.car-damage-rear", "damage.car-damage-left", "damage.car-damage-right", "damage.car-damage-centre",
    "race.flag-status", "race.pit-status", "session.session-type", "timing.session-time-left-ms", "timing.total-laps",
    "tire.temperature.core", "tires.tire-compound-name", "tires.tire-radius",
    "identity.player-car-index", "identity.player-car-class-id", "race.competitor.car-index", "race.competitor.driver-name",
    "race.competitor.car-class-id", "race.competitor.car-class-name", "race.competitor.position", "race.competitor.laps-complete",
    "race.competitor.pit-status", "race.competitor.connected", "timing.competitor.last-lap-time", "timing.competitor.last-lap-valid",
    "electronics.traction-control-level", "electronics.tc-cut", "electronics.abs-level", "electronics.tc-intervention", "electronics.abs-intervention",
  ],
  "ac-evo": ["damage.brake-pad-wear", "damage.car-damage-front", "damage.car-damage-rear", "damage.car-damage-left", "damage.car-damage-right", "damage.car-damage-centre", "race.flag-status", "race.pit-status", "timing.lap-fraction", "session.session-type", "tire.temperature.core", "tire.temperature.surface.representative", "tires.tire-compound-name", "tires.tire-radius", "tire.temperature.surface.inner", "tire.temperature.surface.middle", "tire.temperature.surface.outer", "timing.gap-ahead-ms", "timing.gap-behind-ms", "timing.session-time-left-ms", "timing.total-laps", "identity.player-car-index", "race.competitor.car-index", "race.competitor.car-number", "motion.competitor.position-x", "motion.competitor.position-z", "electronics.traction-control-level" , "electronics.tc-cut", "electronics.abs-level", "electronics.tc-intervention", "electronics.abs-intervention", "aero.drs-active", "fuel.battery-charge-fraction"],
  iracing: ["race.on-pit-road", "timing.lap-fraction", "inputs.clutch", "suspension.suspension-travel-m", "tire.temperature.carcass.left", "tire.temperature.carcass.middle", "tire.temperature.carcass.right", "session.session-type", "timing.total-laps", "timing.session-time-remain", "session.laps-remaining", "session.session-flags", "race.competitor.position", "race.competitor.driver-name", "race.competitor.track-location", "race.competitor.is-pace-car", "timing.competitor.lap-fraction", "timing.competitor.estimated-time", "timing.competitor.relative-gap"],
  lmu: [
    "identity.car-id", "identity.track-id", "identity.player-car-index", "race.on-pit-road", "session.session-type", "timing.lap-fraction", "damage.dent-severity", "tires.wheel-flat", "tires.wheel-detached",
    "race.competitor.car-index", "race.competitor.position", "race.competitor.driver-name", "race.competitor.car-class-id", "race.competitor.laps-complete",
    "motion.competitor.position-x", "motion.competitor.position-z", "motion.competitor.yaw", "motion.competitor.speed", "race.competitor.in-pits", "timing.competitor.last-lap-time",
    "tire.temperature.surface.inner", "tire.temperature.surface.middle", "tire.temperature.surface.outer",
    "fuel.battery-charge-fraction", "fuel.state-of-charge", "fuel.virtual-energy", "diagnostics.regen-kw",
    "engine.rpm", "engine.water-temperature", "engine.oil-temperature", "engine.ignition-starter", "engine.overheating",
    "hybrid.motor.rpm", "hybrid.motor.torque", "hybrid.motor.temperature", "hybrid.motor.water-temperature", "hybrid.motor.state",
    "steering.shaft-torque", "control.throttle", "control.brake", "control.steering", "control.clutch",
    "timing.gap.car-ahead", "timing.gap.car-behind", "timing.gap.place-ahead", "timing.gap.place-behind",
    "diagnostics.best-sector1", "diagnostics.best-sector2", "diagnostics.last-sector1", "diagnostics.last-sector2",
    "diagnostics.current-sector1", "diagnostics.current-sector2", "timing.sector.current-index",
    "weather.rain-intensity", "weather.cloud-coverage", "weather.cloud-darkness", "weather.minimum-path-wetness",
    "weather.maximum-path-wetness", "weather.average-path-wetness", "weather.wind",
    "race.scheduled-stops", "race.penalty-count", "race.pit-stop-count", "race.primary-flag", "race.under-yellow",
    "race.count-lap-flag", "race.in-garage-stall", "race.finish-status", "race.control", "race.yellow-flag-state",
    "race.sector-flags", "session.game-phase", "race.pit-state", "identity.track-limits-steps", "timing.current-lap-valid",
    "electronics.tc-active", "electronics.abs-active", "electronics.traction-control-level", "electronics.abs-level",
    "motion.speed-limiter-active", "diagnostics.rear-flap-activated", "race.rear-flap-legal-status",
    "electronics.motor-map", "electronics.tc-cut-level", "diagnostics.migration", "weather.track-grip-level",
  ],
  "f1-2025": ["aero.active-aero-activation-distance", "aero.active-aero-available", "aero.active-aero-mode", "aero.drs-active", "aero.drs-available", "damage.brakes-damage", "damage.diffuser-damage", "damage.drs-fault", "damage.engine-damage", "damage.ers-fault", "damage.floor-damage", "damage.front-left-wing-damage", "damage.front-right-wing-damage", "damage.rear-wing-damage", "damage.sidepod-damage", "damage.tyres-damage", "diagnostics.vehicle-fia-flags", "electronics.overtake-activation-distance", "electronics.overtake-active", "electronics.overtake-available", "fuel.ers-deploy-mode", "fuel.ers-deployed", "fuel.ers-harvested", "fuel.ers-store-energy", "race.competitor.driver-name", "race.competitor.pit-status", "race.competitor.pit-stops", "race.competitor.position", "race.safety-car-status", "session.session-type", "timing.competitor.gap-to-ahead", "timing.competitor.gap-to-leader", "timing.lap-fraction", "timing.sector.competitor-last.s1", "timing.sector.competitor-last.s2", "timing.sector.competitor-last.s3", "timing.session-time-left-ms", "timing.total-laps", "tires.competitor.age", "tires.competitor.compound", "tires.tire-compound", "weather.rain-percent"],
} as const;
export const LIVE_ENGINEER_GAME_IDS = ["acc", "iracing"] as const;

export function isLiveEngineerGameId(gameId: GameId): gameId is (typeof LIVE_ENGINEER_GAME_IDS)[number] {
  return (LIVE_ENGINEER_GAME_IDS as readonly string[]).includes(gameId);
}
export const ENGINEER_SUPPORTED_GAME_IDS = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"] as const;
export function isEngineerSupportedGameId(gameId: GameId): gameId is (typeof ENGINEER_SUPPORTED_GAME_IDS)[number] {
  return (ENGINEER_SUPPORTED_GAME_IDS as readonly string[]).includes(gameId);
}
const LIVE_ENGINEER_PACE_REQUIRED: Record<string, readonly string[]> = {
  "f1-2025": [
    "identity.player-car-index", "identity.player-car-class-id", "timing.lap-number", "timing.last-lap",
    "timing.current-lap-valid", "race.pit-status", "session.session-type", "race.competitor.car-index",
    "race.competitor.driver-name", "race.competitor.car-class-id",
    "race.competitor.car-class-name", "race.competitor.laps-complete", "race.competitor.pit-status",
    "timing.competitor.last-lap-time", "timing.competitor.last-lap-valid",
  ],
  acc: [
    "identity.player-car-index", "identity.player-car-class-id", "timing.lap-number", "timing.last-lap",
    "timing.current-lap-valid", "race.pit-status", "session.session-type", "race.competitor.car-index",
    "race.competitor.driver-id", "race.competitor.driver-name", "race.competitor.car-class-id",
    "race.competitor.car-class-name", "race.competitor.laps-complete", "race.competitor.pit-status",
    "race.competitor.track-location", "race.competitor.connected", "timing.competitor.last-lap-time", "timing.competitor.last-lap-valid",
  ],
  iracing: [
    "identity.player-car-index", "identity.player-car-class-id", "identity.player-track-surface",
    "timing.lap-number", "timing.last-lap", "race.on-pit-road", "session.session-type",
    "race.competitor.car-index", "race.competitor.driver-id", "race.competitor.driver-name",
    "race.competitor.car-class-id", "race.competitor.car-class-name", "race.competitor.laps-complete",
    "race.competitor.pit-status", "race.competitor.track-location", "timing.competitor.last-lap-time",
  ],
};

export function liveEngineerPaceRequiredSemanticIds(gameId: GameId): readonly string[] {
  return isEngineerSupportedGameId(gameId) ? LIVE_ENGINEER_PACE_REQUIRED[gameId] ?? [] : [];
}

const LIVE_ENGINEER_SPOTTER_SEMANTIC_IDS: Partial<Record<GameId, readonly string[]>> = {
  acc: ["identity.player-car-index", "session.session-state", "motion.position-x", "motion.position-z", "motion.speed", "motion.yaw", "race.pit-status", "race.competitor.car-index", "race.competitor.connected", "motion.competitor.position-x", "motion.competitor.position-z", "motion.competitor.speed", "race.competitor.pit-status"],
  "ac-evo": ["identity.player-car-index", "motion.speed", "race.pit-status", "motion.position-y", "motion.competitor.position-x", "motion.competitor.position-y", "motion.competitor.position-z"],
  lmu: [
    "identity.player-car-index", "motion.position-x", "motion.position-y", "motion.position-z", "motion.yaw", "motion.speed", "race.on-pit-road",
    "race.competitor.car-index", "motion.competitor.position-x", "motion.competitor.position-y", "motion.competitor.position-z", "motion.competitor.yaw", "motion.competitor.speed",
    "race.competitor.in-pits",
  ],
  iracing: ["identity.car-left-right"],
};

export function liveEngineerSpotterSemanticIds(gameId: GameId): readonly string[] {
  return LIVE_ENGINEER_SPOTTER_SEMANTIC_IDS[gameId] ?? [];
}

const RADAR_CAUTION_SEMANTIC_IDS = ["race.safety-car-status", "race.flag-status", "session.session-flags"];
const RADAR_POSITION_SEMANTIC_IDS = [
  "identity.player-car-index", "session.session-state", "motion.speed", "race.pit-status", "race.on-pit-road",
  "race.competitor.car-index", "race.competitor.connected", "race.competitor.pit-status", "race.competitor.is-pace-car",
  "motion.position-y", "motion.competitor.position-x", "motion.competitor.position-y", "motion.competitor.position-z", "motion.competitor.yaw", "motion.competitor.speed",
  ...RADAR_CAUTION_SEMANTIC_IDS,
];
const GAP_TREND_PACE_SEMANTIC_IDS = [
  "identity.player-car-index", "identity.player-car-class-id", "timing.best-lap", "race.competitor.car-index", "race.competitor.driver-name",
  "race.competitor.car-class-id", "timing.competitor.last-lap-time", "timing.competitor.best-lap-time", "timing.competitor.last-lap-valid",
] as const;
const GAP_TREND_SEMANTIC_IDS: Partial<Record<GameId, readonly string[]>> = {
  acc: ["timing.last-lap", "timing.gap-ahead-ms", "timing.gap-behind-ms", "race.competitor.position", ...GAP_TREND_PACE_SEMANTIC_IDS],
  "ac-evo": ["timing.last-lap", "timing.best-lap", "timing.lap-fraction", "timing.gap-ahead-ms", "timing.gap-behind-ms", "race.competitor.car-index", "race.competitor.car-number", "race.competitor.position", "race.competitor.pit-status"],
  "f1-2025": ["timing.last-lap", "race.race-position", "race.competitor.position", "timing.competitor.gap-to-ahead", ...GAP_TREND_PACE_SEMANTIC_IDS],
  iracing: ["timing.last-lap", "timing.competitor.relative-gap", "race.competitor.is-pace-car", "race.competitor.pit-status", ...GAP_TREND_PACE_SEMANTIC_IDS],
  lmu: [
    "timing.last-lap", "timing.gap.car-ahead", "timing.gap.car-behind", "race.competitor.position",
    "motion.position-x", "motion.position-z", "motion.yaw", "race.competitor.in-pits", "motion.competitor.path-lateral", "motion.competitor.track-edge", "timing.competitor.estimated-time",
    ...GAP_TREND_PACE_SEMANTIC_IDS,
  ],
};
const withGapTrendIds = (gameId: GameId, ids: readonly string[]): readonly string[] => [...new Set([...ids, ...(GAP_TREND_SEMANTIC_IDS[gameId] ?? [])])];
const LIVE_RADAR_SEMANTIC_IDS: Partial<Record<GameId, readonly string[]>> = {
  acc: withGapTrendIds("acc", RADAR_POSITION_SEMANTIC_IDS),
  "f1-2025": withGapTrendIds("f1-2025", RADAR_POSITION_SEMANTIC_IDS),
  "ac-evo": withGapTrendIds("ac-evo", RADAR_POSITION_SEMANTIC_IDS),
  lmu: withGapTrendIds("lmu", RADAR_POSITION_SEMANTIC_IDS),
  iracing: withGapTrendIds("iracing", ["identity.car-left-right", "session.session-state", "motion.speed", "race.pit-status", "race.on-pit-road", ...RADAR_CAUTION_SEMANTIC_IDS]),
};

export function liveRadarSemanticIds(gameId: GameId): readonly string[] {
  return LIVE_RADAR_SEMANTIC_IDS[gameId] ?? [];
}

export function liveEngineerRequiredSemanticIds(gameId: GameId): readonly string[] {
  if (!isEngineerSupportedGameId(gameId)) return [];
  return [...new Set([...liveEngineerPaceRequiredSemanticIds(gameId), ...liveEngineerSpotterSemanticIds(gameId)])];
}

export function liveSemanticIds(gameId: GameId): readonly string[] {
  return [...new Set([...LIVE_CORE_SEMANTIC_IDS, ...(LIVE_GAME_SEMANTIC_IDS[gameId] ?? []), ...(gameId === "f1-2025" ? ["identity.telemetry-wire-format", "identity.f1-regulations-2026"] : [])])];
}
