import { expect, test } from "bun:test";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { ScreenStandings } from "@raceiq/shared/telemetry/live/screen-standings";
import { BoardDriverNames, type DriverNameStore } from "../../../live-strategy/screen-standings/driver-names";

const board = (name: string) => ({ gameId: "ac-evo", cars: [{ name, side: "ahead", gapS: 2, position: 4 }] }) as unknown as ScreenStandings;
const trend = (carId: string) => ({ ahead: { carId, gapS: 2 }, behind: null }) as unknown as LiveGapTrendData;

function memoryStore(): DriverNameStore & { saved: Map<string, string> } {
  const saved = new Map<string, string>();
  return {
    saved,
    save: async (sessionId, { carId, name }) => { saved.set(`${sessionId}/${carId}`, name); },
    load: async (sessionId) => [...saved].filter(([key]) => key.startsWith(`${sessionId}/`)).map(([key, name]) => ({ carId: key.split("/")[1]!, name })),
  };
}

/** Shows one name for a while, with a board read every second and two frames per read. */
function hold(names: BoardDriverNames, name: string, carId: string, fromMs: number, toMs: number): void {
  for (let at = fromMs; at <= toMs; at += 500) names.observe(board(name), trend(carId), at, Math.floor(at / 1_000));
}

test("a driver's name is stored with the session and is back after a restart", async () => {
  const store = memoryStore();
  const names = new BoardDriverNames(store);
  await names.start(1);
  hold(names, "P. Gasly", "7", 0, 3_000);
  expect(names.nameOf("7")).toBe("P. Gasly");
  await names.settled();

  const restarted = new BoardDriverNames(store);
  await restarted.start(1);
  expect(restarted.nameOf("7")).toBe("P. Gasly");
  await restarted.start(2);
  expect(restarted.nameOf("7")).toBeUndefined();
});

test("a name next to the wrong car for a moment during an overtake is not stored", async () => {
  const store = memoryStore();
  const names = new BoardDriverNames(store);
  await names.start(1);
  hold(names, "P. Gasly", "7", 0, 3_000);
  hold(names, "E. Ocon", "7", 3_500, 5_000);
  hold(names, "P. Gasly", "7", 5_500, 6_000);
  await names.settled();
  expect([...store.saved]).toEqual([["1/7", "P. Gasly"]]);
});

test("one misread is not a name, however long it stays on screen or if it comes back later", async () => {
  const names = new BoardDriverNames(memoryStore());
  await names.start(1);
  for (let at = 0; at <= 10_000; at += 500) names.observe(board("P. Gaslv"), trend("7"), at, 1);
  names.observe(board("P. Gaslv"), trend("7"), 60_000, 9);
  expect(names.nameOf("7")).toBeUndefined();
});

test("a car known only by its place on the board has no stored name", async () => {
  const names = new BoardDriverNames(memoryStore());
  await names.start(1);
  hold(names, "P. Gasly", "screen:4", 0, 5_000);
  expect(names.nameOf("screen:4")).toBeUndefined();
});
