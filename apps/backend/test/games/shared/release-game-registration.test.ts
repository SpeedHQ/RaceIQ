import { describe, expect, test } from "bun:test";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters, nativeTelemetryGameIds, serverGameAdapters } from "../../../src/games/init";
import { getAllServerGames } from "@raceiq/backend-core/games/registry";

const ids = (adapters: readonly { id: string }[]) => adapters.map((adapter) => adapter.id);
const allGames = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"];

describe("game registration", () => {
  test("registers every supported game in metadata and server registries", () => {
    expect(ids(gameAdapters()).toSorted()).toEqual(allGames.toSorted());
    expect(ids(serverGameAdapters()).toSorted()).toEqual(allGames.toSorted());
  });

  test("keeps repeated server registration idempotent", () => {
    initServerGameAdapters();
    initServerGameAdapters();

    expect(ids(getAllServerGames())).toEqual(ids(serverGameAdapters()));
  });

  test("lists every native telemetry game", () => {
    expect(nativeTelemetryGameIds()).toEqual(["acc", "ac-evo", "iracing", "lmu", "ams2"]);
  });
});
