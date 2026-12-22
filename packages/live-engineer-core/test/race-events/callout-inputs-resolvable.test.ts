import { describe, expect, test } from "bun:test";
import { KNOWN_GAME_IDS, type GameId } from "@raceiq/shared/games/ids";
import { TELEMETRY_CATALOG } from "@raceiq/shared/telemetry/catalog/data";
import { RACE_ENGINEER_CALLOUT_SEMANTIC_IDS } from "@raceiq/shared/telemetry/live/race-engineer-callout-contract";
import type { TelemetryPacket } from "@raceiq/shared/telemetry/types";
import { compileTelemetryResolver } from "@raceiq/telemetry-core/telemetry/resolver/compile";
import { GAME_CALLOUTS } from "../../src/race-events/games";
import { SOURCE_IDS } from "../../src/race-events/sources";
import { frameHandlerOf, type AnyHandler } from "../../src/race-events/types";

const OPPONENT_TRAFFIC_EVENTS: readonly string[] = ["incident", "hazard", "risky-driver-near"];
const OPPONENT_TRAFFIC_GAMES: readonly GameId[] = ["ac-evo", "lmu"];

// AC Evo publishes no sector index the resolver can read, so its tyre callout cannot fire yet. Remove once fixed.
const KNOWN_UNREADABLE: Partial<Record<GameId, readonly string[]>> = { "ac-evo": ["timing.sector.current-index (tyre-temperature)"] };

const LIVE_FRAME_IDS: ReadonlySet<string> = new Set(RACE_ENGINEER_CALLOUT_SEMANTIC_IDS);
// The live frame omits the current lap time. Lap calls only lose a late-time cutoff; the pace calls listed here cannot fire yet.
const LATE_TIME_CUTOFF = "timing.current-lap (lap-time)";
const KNOWN_NOT_DELIVERED: Partial<Record<GameId, readonly string[]>> = {
  "ac-evo": ["timing.current-lap (pace-update)"],
  lmu: ["timing.current-lap (pace-update)"],
};

const supportedHandlers = (game: GameId) =>
  Object.entries(GAME_CALLOUTS[game]).flatMap(([event, cell]) => {
    const handler = cell.status === "supported" ? frameHandlerOf(cell.handler as AnyHandler) : undefined;
    return handler ? [{ event, handler }] : [];
  });

const hasExecutor = (game: GameId, semanticId: string): boolean => {
  const resolver = compileTelemetryResolver<TelemetryPacket>(TELEMETRY_CATALOG, { simulator: game, requested: [{ semanticId }] });
  const view = resolver.createFrameView({ gameId: game } as TelemetryPacket, {
    timestamp: { domain: "session", milliseconds: 0 }, updateSequence: 0n,
  });
  return !view.resolveValue(resolver.slot(semanticId)).limitations.some((limitation) => limitation.startsWith("unsupported-"));
};

describe("supported callouts only depend on telemetry the resolver can read", () => {
  for (const game of KNOWN_GAME_IDS) {
    test(game, () => {
      const needed = new Map<string, string>();
      for (const { event, handler } of supportedHandlers(game)) {
        for (const id of [...handler.requires, ...handler.readiness] as string[]) needed.set(id, event);
      }
      for (const [source, byGame] of Object.entries(SOURCE_IDS)) {
        for (const id of (byGame as Record<GameId, readonly string[] | null>)[game] ?? []) needed.set(id, `source:${source}`);
      }
      const broken = [...needed].filter(([id]) => !hasExecutor(game, id)).map(([id, owner]) => `${id} (${owner})`);
      expect(broken).toEqual([...(KNOWN_UNREADABLE[game] ?? [])]);
    });

    test(`${game} callouts read only telemetry the live frame carries`, () => {
      const missing = supportedHandlers(game).flatMap(({ event, handler }) =>
        ([...handler.requires, ...handler.readiness, ...handler.optional] as string[])
          .filter((id) => !LIVE_FRAME_IDS.has(id)).map((id) => `${id} (${event})`)).filter((entry) => entry !== LATE_TIME_CUTOFF);
      expect(missing).toEqual([...(KNOWN_NOT_DELIVERED[game] ?? [])]);
    });

    test(`${game} traffic callouts have an opponent feed`, () => {
      const unfed = supportedHandlers(game)
        .filter(({ event }) => OPPONENT_TRAFFIC_EVENTS.includes(event) && !OPPONENT_TRAFFIC_GAMES.includes(game))
        .map(({ event }) => event);
      expect(unfed).toEqual([]);
    });
  }
});
