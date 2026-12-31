import { gt7Parser } from "@raceiq/game-gt7/parser";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { setMirroredRunningGame } from "@raceiq/backend-core/games/running-game";
import { LapDetector } from "@raceiq/game-sdk/lap-detection/detector";
import { getServerGame, registerServerGame } from "@raceiq/game-sdk/games/registry";

/** The app has a GT7 parser but no server adapter yet, so the suite supplies one around the real parser. */
export function registerGt7TestGame(): void {
  registerServerGame({
    ...getServerGame("fm-2023"),
    ...gameAdapters({ gt7: true }).find(({ id }) => id === "gt7")!,
    parserStateIsFrameLocal: false,
    processNames: [],
    trackGeometry: undefined,
    ...gt7Parser,
    createLapDetector: (options) => new LapDetector({ ...options, bypassPacketRateFilter: true }),
  } as ReturnType<typeof getServerGame>);
}

/** GT7 datagrams have the length of a Forza packet, so detection needs to know which game runs. */
export async function whileGt7Runs<T>(work: () => Promise<T>): Promise<T> {
  setMirroredRunningGame("gt7");
  try {
    return await work();
  } finally {
    setMirroredRunningGame(null);
  }
}
