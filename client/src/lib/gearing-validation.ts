import { getGame } from "@raceiq/shared/games/registry";
import { isGearingSampleValid } from "@raceiq/shared/games/telemetry";
import type { GearingSample } from "./gearing-telemetry";

/**
 * Check whether a telemetry sample is clean enough to be used for
 * power-curve accumulation. Rules resolve from the game adapter's
 * declared `telemetry.gearing` semantics; games without declared rules
 * accept every sample. Adapts the canonical sample (boolean race, raw gear)
 * into the shared packet-shaped validity check.
 */
export function isSampleValid(packet: GearingSample): boolean {
  return isGearingSampleValid({ IsRaceOn: packet.raceActive ? 1 : 0, Gear: packet.Gear }, getGame(packet.gameId).telemetry);
}
