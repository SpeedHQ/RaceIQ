import type { GameId } from "@raceiq/shared/games/ids";
import type { RaceEventKey } from "../../race-events/types";
import { damageFilter } from "./damage";
import { flagFilter } from "./flags";
import { positionGainFilter } from "./position-gain";
import { riskContextFilter } from "./risk-context";
import { slowCarFilter } from "./slow-car";
import { incidentFilter, stoppedCarFilter } from "./stopped-car";
import { spotterFilter } from "./spotter";
import type { CalloutPriority, CalloutRule } from "./types";

const DEFAULT_EXPIRES_MS = 12_000;
const SPOTTER_EXPIRES_MS = 2_000;
const HAZARD_EXPIRES_MS = 4_000;

const PRIORITIES = {
  "position-changed": "low",
  "pre-lights": "low", "green-flag": "low", "final-lap": "low", "lap-completed": "low", "pace-update": "low",
  "race-time-remaining": "low", "race-finished": "low", "session-ended": "low",
  "fuel-low": "normal", "fuel-critical": "high", "pit-this-lap": "normal", "pit-pit-pit": "high",
  "fuel-save-required": "normal", "fuel-box-required": "high", "fuel-to-finish": "low", "push-now": "low",
  "pit-entry": "low", "pit-exit": "low",
  "flag-change": "normal", "penalty-issued": "normal", "track-cut": "normal", "standings-penalty": "normal", "incident-limit-near": "normal", "pace-lineup": "normal", "rain-changed": "low",
  "drs-open": "low", "drs-closed": "low",
  "tyres-cold": "normal", "tyres-hot": "normal", "tyres-cooking": "high", "tyres-normal": "normal",
  "tyres-cliff": "high", "tyres-dead": "high",
  "water-temperature-hot": "high", "water-temperature-clear": "low",
  "damage-reported": "normal",
  "gap-ahead-closing": "low", "gap-ahead-growing": "low", "gap-behind-closing": "low", "gap-behind-growing": "low",
  "gap-ahead-still-closing": "low", "gap-ahead-still-growing": "low", "gap-behind-still-closing": "low", "gap-behind-still-growing": "low",
  "gap-ahead-reversed-closing": "low", "gap-ahead-reversed-growing": "low", "gap-behind-reversed-closing": "low", "gap-behind-reversed-growing": "low",
  "battle-ahead": "low",
  "lap-pace-neighbour": "low",
  "hazard-stopped-ahead": "high", "hazard-slow-ahead": "high", "incident-crash": "high", "incident-pileup": "high",
  "opponent-lap-completed": "low", "multiclass-traffic": "low", "heavy-traffic-ahead": "low", "risky-driver-ahead": "low", "risky-driver-behind": "low", "driver-changed": "low",
  "spotter-position": "low", "spotter-overlap": "high",
} as const satisfies Record<RaceEventKey, CalloutPriority>;

const RACE_EVENT_KEYS = Object.keys(PRIORITIES) as RaceEventKey[];
const RISK_CONTEXT_KEYS = RACE_EVENT_KEYS.filter((key) => key.startsWith("gap-") || key.startsWith("risky-driver-"));

const INCIDENT_KEYS = ["incident-crash", "incident-pileup"] as const;

/** Their detectors already say each thing once. */
const UNCOOLED_KEYS: ReadonlySet<RaceEventKey> = new Set(["damage-reported", "lap-completed", "lap-pace-neighbour", "incident-limit-near", "standings-penalty", "fuel-box-required", "tyres-cliff", "tyres-dead"]);

const baseRule = (eventKey: RaceEventKey): CalloutRule => ({
  speak: eventKey !== "opponent-lap-completed" && eventKey !== "spotter-position",
  priority: PRIORITIES[eventKey],
  cooldown: UNCOOLED_KEYS.has(eventKey) ? "none" : "default",
  expiresMs: DEFAULT_EXPIRES_MS,
});

export const defaultRules = (): Record<RaceEventKey, CalloutRule> => {
  const rules = {} as Record<RaceEventKey, CalloutRule>;
  for (const eventKey of RACE_EVENT_KEYS) rules[eventKey] = baseRule(eventKey);
  rules["damage-reported"] = { ...rules["damage-reported"], settleMs: 3_000, wheelDetachedRank: 2, filter: damageFilter };
  rules["flag-change"] = { ...rules["flag-change"], settleMs: 500, urgentFlags: ["red", "black"], filter: flagFilter };
  rules["hazard-slow-ahead"] = { ...rules["hazard-slow-ahead"], expiresMs: HAZARD_EXPIRES_MS, filter: slowCarFilter };
  rules["hazard-stopped-ahead"] = { ...rules["hazard-stopped-ahead"], expiresMs: HAZARD_EXPIRES_MS, filter: stoppedCarFilter };
  for (const eventKey of INCIDENT_KEYS) rules[eventKey] = { ...rules[eventKey], expiresMs: HAZARD_EXPIRES_MS, filter: incidentFilter };
  for (const eventKey of RISK_CONTEXT_KEYS) rules[eventKey] = { ...rules[eventKey], filter: riskContextFilter };
  rules["position-changed"] = { ...rules["position-changed"], settleMs: 3_000, staleMs: 10_000, packRadiusM: 40, filter: positionGainFilter };
  rules["spotter-overlap"] = {
    ...rules["spotter-overlap"], cooldown: "none", expiresMs: SPOTTER_EXPIRES_MS, quietMs: 3_000,
    spotter: { overlapDelayMs: 0, alongsideHoldMs: 800, clearDelayMs: 500, stillThereMs: 3_000, staleStateMs: 5_000 },
    filter: spotterFilter,
  };
  return rules;
};

const STRATEGY_NO_COOLDOWN = ["replacement-plan-created", "plan-switched", "plan-adopted"];

export const strategyRule = (eventKey: string, priority: CalloutPriority): CalloutRule => ({
  speak: true,
  priority,
  cooldown: STRATEGY_NO_COOLDOWN.includes(eventKey) ? "none" : "default",
  expiresMs: DEFAULT_EXPIRES_MS,
});

const SURFACE_TYRE_PRIORITIES = { "tyres-cold": "normal", "tyres-cooking": "normal", "tyres-hot": "low", "tyres-normal": "low" } as const satisfies Partial<Record<RaceEventKey, CalloutPriority>>;

export const GAME_PRIORITY_OVERRIDES: Partial<Record<GameId, Partial<Record<RaceEventKey, CalloutPriority>>>> = {
  ams2: SURFACE_TYRE_PRIORITIES,
  "fm-2023": SURFACE_TYRE_PRIORITIES,
  lmu: SURFACE_TYRE_PRIORITIES,
};
