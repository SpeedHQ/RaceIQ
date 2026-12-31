import { Hono } from "hono";
import { readGameData } from "@raceiq/game-catalogs/games/read-game-data";
import { GameIdSchema } from "@raceiq/shared/games/ids";

export const gameDataRoutes = new Hono().get("/api/game-data/:gameId", (c) => {
  const gameId = GameIdSchema.safeParse(c.req.param("gameId"));
  if (!gameId.success) return c.json({ error: "Unknown game" }, 404);
  return c.json(readGameData(gameId.data), 200);
});
