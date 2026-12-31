import { describe, expect, test } from "bun:test";
import { defaultFeatureFlags } from "@raceiq/shared/platform/runtime/release-feature-flags";
import { gameAdapters } from "@raceiq/game-catalogs/games/init";
import { initServerGameAdapters, serverGameAdapters } from "../../../../src/games/init";
import { getAllServerGames } from "@raceiq/game-sdk/games/registry";

const ids = (adapters: readonly { id: string }[]) => adapters.map((adapter) => adapter.id);
// GT7 metadata is available in the parser foundation; server capture comes later.
const serverGames = ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu", "ams2", "raceroom"];

describe("game registration", () => {
  test("keeps GT7 out of the default catalog", () => {
    expect(ids(gameAdapters()).toSorted()).toEqual(serverGames.toSorted());
  });

  test("allows GT7 metadata opt-in without enabling server capture in the parser foundation", () => {
    expect(ids(gameAdapters({ gt7: true })).toSorted()).toEqual([...serverGames, "gt7"].toSorted());
    expect(ids(serverGameAdapters()).toSorted()).toEqual(serverGames.toSorted());
  });

  test("leaves RaceRoom out when its release flag is off", () => {
    const { raceRoom } = defaultFeatureFlags(true);
    const released = serverGames.filter((id) => id !== "raceroom").toSorted();
    expect(ids(gameAdapters({ raceRoom })).toSorted()).toEqual(released);
    expect(ids(serverGameAdapters({ raceRoom })).toSorted()).toEqual(released);
  });

  test("keeps repeated server registration idempotent", () => {
    initServerGameAdapters();
    initServerGameAdapters();

    expect(ids(getAllServerGames())).toEqual(ids(serverGameAdapters()));
  });
});
