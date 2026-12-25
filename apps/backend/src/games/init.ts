import { initServerGameAdapters as initGameServers } from "@raceiq/game-servers";
import { registerRaceStrategyFeature } from "@raceiq/race-strategy-core/server";

export { serverGameAdapters } from "@raceiq/game-servers";

/** Register server game adapters. Call once at server startup. */
export function initServerGameAdapters(enableGt7 = false): void {
  registerRaceStrategyFeature();
  initGameServers(enableGt7);
}
