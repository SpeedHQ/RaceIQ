import type { GameId } from "@raceiq/shared/games/ids";
import type { FourWheels } from "@raceiq/shared/racing/live/strategy";
import type { WetnessBucket } from "@raceiq/shared/racing/strategy/race-time-strategy";
import type { RacePlanWeatherCategory } from "@raceiq/shared/racing/strategy/race-plan";

export type CompoundClass = "dry" | "inter" | "wet" | "unknown";

/** F1 2025 race pit stops cannot replenish fuel. Fuel usage remains a measured resource. */
export function supportsRaceRefueling(gameId: GameId): boolean {
  return gameId !== "f1-2025";
}

const TIRE_COMPOUND_GAMES: Partial<Record<string, true>> = { "f1-2025": true, acc: true, "ac-evo": true, lmu: true };
const WEATHER_GAMES: Partial<Record<string, true>> = { "f1-2025": true, lmu: true };

/** Games whose telemetry names the fitted tire compound; others record null compounds by design. */
export function reportsTireCompounds(gameId: string): boolean {
  return TIRE_COMPOUND_GAMES[gameId] === true;
}

const FORZA_COMPOUNDS = ["stock", "street", "sport", "soft", "medium", "hard", "wet", "drag"] as const;
const GENERIC_COMPOUNDS = ["soft", "medium", "hard", "wet"] as const;

/** Compounds a driver can declare for laps whose telemetry cannot name the fitted compound. */
export function declaredCompoundOptions(gameId: string): readonly string[] {
  if (reportsTireCompounds(gameId)) return [];
  return gameId === "fm-2023" ? FORZA_COMPOUNDS : GENERIC_COMPOUNDS;
}

/** Games whose telemetry classifies dry or wet conditions; others record unknown weather. */
export function reportsWeather(gameId: string): boolean {
  return WEATHER_GAMES[gameId] === true;
}

/** Games without a weather channel record unknown weather, which stays usable for a driver-chosen dry or wet plan. */
export function weatherMatches(gameId: string, recorded: RacePlanWeatherCategory, requested: "any" | RacePlanWeatherCategory): boolean {
  return requested === "any" || recorded === requested || recorded === "unknown" && !reportsWeather(gameId);
}

/** A null compound blocks planning only when the game should have reported one. */
export function compoundsKnown(gameId: string, compounds: readonly (string | null)[]): boolean {
  return !reportsTireCompounds(gameId) || compounds.every((compound) => compound !== null);
}

export function compoundClass(_gameId: GameId, compound: string | null | undefined): CompoundClass {
  if (compound == null) return "unknown";
  const value = compound.trim().toLowerCase();
  if (value.length === 0 || value === "unknown" || value === "none" || value === "default") return "unknown";
  if (value.includes("inter")) return "inter";
  if (value.includes("wet") || value.includes("rain") || value.includes("flood")) return "wet";
  if (value.includes("dry") || value.includes("slick") || value.includes("soft") || value.includes("medium") || value.includes("hard")) return "dry";
  return "unknown";
}

export function compoundFeasibleForWetness(gameId: GameId, compound: string | null | undefined, wetness: WetnessBucket): boolean {
  const kind = compoundClass(gameId, compound);
  if ((wetness === "wet" || wetness === "very-wet") && kind === "dry") return false;
  if (wetness === "dry" && kind === "wet") return false;
  return true;
}

export function f1TwoCompoundRuleApplies(gameId: GameId, minPitStops: number): boolean {
  return gameId === "f1-2025" && minPitStops >= 1;
}

export function meetsF1TwoCompoundRule(gameId: GameId, minPitStops: number, stints: readonly { compounds: FourWheels<string | null> }[]): boolean {
  if (!f1TwoCompoundRuleApplies(gameId, minPitStops)) return true;
  const dryCompounds = new Set<string>();
  for (const stint of stints) {
    for (const compound of stint.compounds) {
      const kind = compoundClass(gameId, compound);
      if (kind === "inter" || kind === "wet") return true;
      if (kind === "dry" && compound != null) dryCompounds.add(compound.trim().toLowerCase());
    }
  }
  return dryCompounds.size >= 2;
}

/** F1: one stop when the sim reports a pit window; with no live session, none in a five-lap sprint. */
export function defaultMinPitStops(gameId: GameId, totalLaps: number, pitWindowIdealLap?: number | null): number {
  if (gameId !== "f1-2025") return 0;
  if (pitWindowIdealLap != null) return pitWindowIdealLap > 0 ? 1 : 0;
  return totalLaps > 5 ? 1 : 0;
}

export function weatherCategoryForWetness(wetness: WetnessBucket): RacePlanWeatherCategory {
  if (wetness === "dry") return "dry";
  if (wetness === "unknown") return "unknown";
  return "wet";
}

const WETNESS_ORDER: Record<WetnessBucket, number> = {
  dry: 0,
  damp: 1,
  wet: 2,
  "very-wet": 3,
  unknown: -1,
};

export function wetnessRank(wetness: WetnessBucket): number {
  return WETNESS_ORDER[wetness];
}

export function wettestWetness(a: WetnessBucket, b: WetnessBucket): WetnessBucket {
  if (a === b) return a;
  if (a === "unknown") return b;
  if (b === "unknown") return a;
  return WETNESS_ORDER[a] >= WETNESS_ORDER[b] ? a : b;
}
