import type { Board, BoardIndex } from "@speedhq/live-client";
import { zValidator } from "@hono/zod-validator";
import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { getAcEvoCarByDisplayName } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { Effect } from "effect";
import { Hono } from "hono";
import { z } from "zod";
import { LEADERBOARD_GAME_IDS, type LapAid, type LeaderboardCar, type LeaderboardLap, type LeaderboardTrack } from "../contracts/leaderboard";
import { createWorkerApi, type WorkerApi } from "./worker-api";

const DEFAULT_BOARDS_URL = "https://online.getraceiq.com";
const PARALLEL_BOARDS = 8;

type BoardSummary = BoardIndex["boards"][number];
type BoardRow = Board["rows"][number];

const ASSISTS: Readonly<Record<string, LapAid>> = {
  tc: "tc", abs: "abs", steering: "steering", braking: "braking", gearbox: "gearbox", pit: "pit", pitRelease: "pitRelease",
  racingLine: "racingLine", ers: "ersAssist", drs: "drsAssist",
};
/** F1 numbers a manual gearbox 1, which is no help. */
const isAssistUsed = (name: string, level: string | number | boolean) => name === "gearbox" ? Number(level) > 1 : Boolean(level) && level !== "off";

/** Only what the recording shows was used: a value the game does not report is left out. */
function aidsOf({ assists, aids }: BoardRow): LapAid[] {
  const used = Object.entries(assists ?? {}).flatMap(([name, level]) => {
    const aid = Object.hasOwn(ASSISTS, name) ? ASSISTS[name]! : null;
    return aid && isAssistUsed(name, level) ? [aid] : [];
  });
  if (aids?.ers) used.push("ers");
  if (aids?.drs) used.push("drs");
  return used;
}

const gameQuery = zValidator("query", z.object({ gameId: z.string() }));
const trackQuery = zValidator("query", z.object({ gameId: z.string(), trackId: z.string().min(1).max(512) }));

const localTrackId = (board: BoardSummary) => board.gameId === "ac-evo" ? acEvoTrackId(board.trackId, board.layoutId) : board.trackId;

function carOf(board: BoardSummary): LeaderboardCar {
  if (board.gameId === "f1-2025") return { id: board.carId, name: board.carName, class: "F1", imageUrl: null };
  const car = getAcEvoCarByDisplayName(board.carId);
  return {
    id: board.carId,
    name: car?.name ?? board.carName,
    class: car?.class ?? "Unknown",
    imageUrl: car?.model ? `/car-images/ac-evo-${acEvoCarImageModel(car.model)}.png` : null,
  };
}

const boardsOf = (api: WorkerApi, gameId: string) => LEADERBOARD_GAME_IDS.has(gameId)
  ? api.boards().pipe(Effect.map(({ boards }) => boards.filter((board) => board.gameId === gameId)))
  : Effect.succeed([]);

const tracksOf = (api: WorkerApi, gameId: string) => boardsOf(api, gameId).pipe(Effect.map((boards) => {
  const tracks = new Map<string, LeaderboardTrack>();
  for (const board of boards) {
    const trackId = localTrackId(board);
    const track = tracks.get(trackId) ?? { trackId, name: board.trackName, layout: board.layoutId, drivers: 0 };
    track.drivers += board.entries;
    tracks.set(trackId, track);
  }
  return [...tracks.values()];
}));

const lapsOf = (api: WorkerApi, gameId: string, trackId: string) => Effect.gen(function* () {
  const boards = (yield* boardsOf(api, gameId)).filter((board) => localTrackId(board) === trackId);
  const laps = yield* Effect.forEach(boards, (board) => api.board(board.boardId).pipe(
    Effect.map((file): LeaderboardLap[] => {
      const car = carOf(board);
      return file?.rows.map(({ assists, aids, ...row }) => ({ ...row, aids: aidsOf({ ...row, assists, aids }), car })) ?? [];
    }),
  ), { concurrency: PARALLEL_BOARDS });
  return laps.flat();
});

export function createLeaderboardRoutes(baseUrl = process.env.RACEIQ_BOARDS_URL ?? DEFAULT_BOARDS_URL) {
  const api = createWorkerApi({ baseUrl });
  return new Hono()
    .get("/api/online/leaderboard/tracks", gameQuery, async (c) => {
      const tracks = await Effect.runPromise(tracksOf(api, c.req.valid("query").gameId).pipe(Effect.orElseSucceed(() => null)));
      return tracks ? c.json({ tracks }) : c.json({ error: "service_unavailable" as const }, 503);
    })
    .get("/api/online/leaderboard/laps", trackQuery, async (c) => {
      const { gameId, trackId } = c.req.valid("query");
      const laps = await Effect.runPromise(lapsOf(api, gameId, trackId).pipe(Effect.orElseSucceed(() => null)));
      return laps ? c.json({ laps }) : c.json({ error: "service_unavailable" as const }, 503);
    });
}
export type LeaderboardRoutes = ReturnType<typeof createLeaderboardRoutes>;
