import { zValidator } from "@hono/zod-validator";
import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { getAcEvoCarByDisplayName } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { Effect } from "effect";
import { Hono } from "hono";
import { z } from "zod";
import { LEADERBOARD_GAME_IDS, type LapAid, type LeaderboardCar, type LeaderboardLap, type LeaderboardTrack } from "../contracts/leaderboard";

const DEFAULT_BOARDS_URL = "https://boards.getraceiq.com";
const REQUEST_TIMEOUT = "8 seconds";
const PARALLEL_BOARDS = 8;

const IndexFile = z.object({
  boards: z.array(z.object({
    boardId: z.string().regex(/^[0-9a-z]{1,64}$/),
    gameId: z.string(),
    carId: z.string(),
    carName: z.string(),
    trackId: z.string(),
    trackName: z.string(),
    layoutId: z.string(),
    entries: z.number().int().nonnegative(),
  })),
});
type Board = z.infer<typeof IndexFile>["boards"][number];

const BoardFile = z.object({
  rows: z.array(z.object({
    lapId: z.string(),
    driver: z.object({ userId: z.string(), displayName: z.string() }),
    lapTimeMs: z.number().int().positive(),
    acceptedAt: z.string(),
    gameVersion: z.string().nullable(),
    assists: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).nullish(),
    aids: z.object({ ers: z.boolean().nullable(), drs: z.boolean().nullable() }).nullish(),
  })),
});

type BoardRow = z.infer<typeof BoardFile>["rows"][number];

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

/** `null` when the file does not exist: a board that lost its last lap is deleted. */
const readFile = <T>(baseUrl: string, path: string, schema: z.ZodType<T>) =>
  Effect.tryPromise(async (signal) => {
    const response = await fetch(`${baseUrl}/v1/${path}`, { signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Leaderboard file returned ${response.status}`);
    return schema.parse(await response.json());
  }).pipe(Effect.timeout(REQUEST_TIMEOUT));

const localTrackId = (board: Board) => board.gameId === "ac-evo" ? acEvoTrackId(board.trackId, board.layoutId) : board.trackId;

function carOf(board: Board): LeaderboardCar {
  if (board.gameId === "f1-2025") return { id: board.carId, name: board.carName, class: "F1", imageUrl: null };
  const car = getAcEvoCarByDisplayName(board.carId);
  return {
    id: board.carId,
    name: car?.name ?? board.carName,
    class: car?.class ?? "Unknown",
    imageUrl: car?.model ? `/car-images/ac-evo-${acEvoCarImageModel(car.model)}.png` : null,
  };
}

const boardsOf = (baseUrl: string, gameId: string) => LEADERBOARD_GAME_IDS.has(gameId)
  ? readFile(baseUrl, "index.json", IndexFile).pipe(Effect.map((index) => index?.boards.filter((board) => board.gameId === gameId) ?? []))
  : Effect.succeed([]);

const tracksOf = (baseUrl: string, gameId: string) => boardsOf(baseUrl, gameId).pipe(Effect.map((boards) => {
  const tracks = new Map<string, LeaderboardTrack>();
  for (const board of boards) {
    const trackId = localTrackId(board);
    const track = tracks.get(trackId) ?? { trackId, name: board.trackName, layout: board.layoutId, drivers: 0 };
    track.drivers += board.entries;
    tracks.set(trackId, track);
  }
  return [...tracks.values()];
}));

const lapsOf = (baseUrl: string, gameId: string, trackId: string) => Effect.gen(function* () {
  const boards = (yield* boardsOf(baseUrl, gameId)).filter((board) => localTrackId(board) === trackId);
  const laps = yield* Effect.forEach(boards, (board) => readFile(baseUrl, `boards/${board.boardId}.json`, BoardFile).pipe(
    Effect.map((file): LeaderboardLap[] => {
      const car = carOf(board);
      return file?.rows.map(({ assists, aids, ...row }) => ({ ...row, aids: aidsOf({ ...row, assists, aids }), car })) ?? [];
    }),
  ), { concurrency: PARALLEL_BOARDS });
  return laps.flat();
});

export function createLeaderboardRoutes(baseUrl = process.env.RACEIQ_BOARDS_URL ?? DEFAULT_BOARDS_URL) {
  return new Hono()
    .get("/api/online/leaderboard/tracks", gameQuery, async (c) => {
      const tracks = await Effect.runPromise(tracksOf(baseUrl, c.req.valid("query").gameId).pipe(Effect.orElseSucceed(() => null)));
      return tracks ? c.json({ tracks }) : c.json({ error: "service_unavailable" as const }, 503);
    })
    .get("/api/online/leaderboard/laps", trackQuery, async (c) => {
      const { gameId, trackId } = c.req.valid("query");
      const laps = await Effect.runPromise(lapsOf(baseUrl, gameId, trackId).pipe(Effect.orElseSucceed(() => null)));
      return laps ? c.json({ laps }) : c.json({ error: "service_unavailable" as const }, 503);
    });
}
export type LeaderboardRoutes = ReturnType<typeof createLeaderboardRoutes>;
