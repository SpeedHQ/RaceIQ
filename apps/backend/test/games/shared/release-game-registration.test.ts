import { describe, expect, test } from "bun:test";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters, serverGameAdapters } from "../../../src/games/init";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";

const ids = (adapters: readonly { id: string }[]) => adapters.map((adapter) => adapter.id);
// GT7 metadata is available in the parser foundation; server capture comes later.
const serverGames = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2"];

describe("game registration", () => {
  test("registers GT7 metadata without enabling server capture in the parser foundation", () => {
    expect(ids(gameAdapters()).toSorted()).toEqual([...serverGames, "gt7"].toSorted());
    expect(ids(serverGameAdapters()).toSorted()).toEqual(serverGames.toSorted());
  });

  test("keeps repeated server registration idempotent", () => {
    initServerGameAdapters();
    initServerGameAdapters();

    expect(ids(getAllServerGames())).toEqual(ids(serverGameAdapters()));
  });
});
