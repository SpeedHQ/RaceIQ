import { expect, test } from "bun:test";
import { decodeWorkerServerAdapters } from "@raceiq/lap-replay/server/scene-engine/server-adapters";
import { serverGameAdapters } from "../../../src/games/init";

test("decode worker registers the same server adapters as the server", () => {
  expect(decodeWorkerServerAdapters.map((adapter) => adapter.id).sort()).toEqual(serverGameAdapters().map((adapter) => adapter.id).sort());
});
