import { describe, expect, test } from "bun:test";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters, serverGameAdapters } from "../../../../src/games/init";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";

const ids = (adapters: readonly { id: string }[]) => adapters.map((adapter) => adapter.id);
const serverGames = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"];

describe("game registration", () => {
  test("keeps GT7 out of the default catalog", () => {
    expect(ids(gameAdapters()).toSorted()).toEqual(serverGames.toSorted());
  });

  test("enables GT7 catalog and capture only when opted in", () => {
    expect(ids(gameAdapters(true)).toSorted()).toEqual([...serverGames, "gt7"].toSorted());
    expect(ids(serverGameAdapters()).toSorted()).toEqual(serverGames.toSorted());
    expect(ids(serverGameAdapters(true)).toSorted()).toEqual([...serverGames, "gt7"].toSorted());
  });

  test("keeps repeated server registration idempotent", () => {
    initServerGameAdapters();
    initServerGameAdapters();

    expect(ids(getAllServerGames()).filter(id => id !== "gt7")).toEqual(ids(serverGameAdapters()));
  });
});
