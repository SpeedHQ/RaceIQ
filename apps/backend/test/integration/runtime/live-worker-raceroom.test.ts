import { expect, test } from "bun:test";
import { R3E, snapshot } from "@raceiq/game-raceroom/test-support/snapshot";
import { NATIVE_GAMES } from "../../../src/live-worker/protocol";
import { createGameSource } from "../../../src/live-worker/sources";

test("the live worker reads RaceRoom and ends its session after the frames before it", async () => {
  const ended = snapshot(0, 0.03);
  ended.writeInt32LE(-1, R3E.session_type);
  const reads = [snapshot(0, 0.01), snapshot(0, 0.02), ended];
  const queued: string[] = [];
  const exhausted = Promise.withResolvers<void>();
  const source = createGameSource("raceroom", {
    readers: {
      raceroom: {
        readLatest() {
          const memory = reads.shift() ?? null;
          if (!memory) exhausted.resolve();
          return memory;
        },
        disconnect() {},
        stop() {},
      },
    },
    queue: {
      frame: ({ gameId }) => { queued.push(`frame ${gameId}`); },
      task: async () => { queued.push("task"); },
    },
    send() {},
  });

  source.start();
  await exhausted.promise;
  await source.stop();

  expect(NATIVE_GAMES).toContain("raceroom");
  expect(queued).toEqual(["task", "frame raceroom", "frame raceroom", "task", "frame raceroom"]);
});
