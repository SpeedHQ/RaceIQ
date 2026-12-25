import { expect, test } from "bun:test";
import "client/src/stories/SessionsPage.stories";
import { useGameStore } from "@raceiq/client-platform/stores/game";
test("loading the sessions stories does not select a game globally", () => {
  expect(useGameStore.getState().gameId).toBeNull();
});
