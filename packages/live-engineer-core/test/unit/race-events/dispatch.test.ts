import { describe, expect, test } from "bun:test";
import { supportedHandlers } from "@raceiq/live-engineer-core/race-events/dispatch";
import { GAME_CALLOUTS } from "@raceiq/live-engineer-core/race-events/games";
import { CALLOUTS, type AnyHandler, type CalloutEventId } from "@raceiq/live-engineer-core/race-events/types";
import type { GameId } from "@raceiq/shared/games/ids";

type Cell = { status: string; handler?: AnyHandler };

describe("supportedHandlers", () => {
  for (const game of Object.keys(GAME_CALLOUTS) as GameId[]) {
    test(`${game}: every supported cell is dispatched`, () => {
      const cells = GAME_CALLOUTS[game] as Readonly<Record<CalloutEventId, Cell>>;
      for (const event of Object.keys(CALLOUTS) as CalloutEventId[]) {
        const cell = cells[event];
        if (cell.status !== "supported" || cell.handler === undefined) continue;
        const { frame, radar } = supportedHandlers(game, CALLOUTS[event].family);
        const handler = cell.handler;
        const dispatched = handler.kind === "frame" ? frame.includes(handler) : radar.includes(handler);
        expect({ game, event, dispatched }).toEqual({ game, event, dispatched: true });
      }
    });
  }

  test("gap-trend dispatches before risky-driver-near so risk context can replace the standalone warning", () => {
    for (const game of Object.keys(GAME_CALLOUTS) as GameId[]) {
      const cells = GAME_CALLOUTS[game] as Readonly<Record<CalloutEventId, Cell>>;
      const risky = cells["risky-driver-near"].handler;
      const gap = cells["gap-trend"].handler;
      if (cells["risky-driver-near"].status !== "supported" || cells["gap-trend"].status !== "supported" || !risky || !gap) continue;
      const { frame } = supportedHandlers(game, "Timings");
      expect(frame.indexOf(gap as never)).toBeLessThan(frame.indexOf(risky as never));
    }
  });
});
