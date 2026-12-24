import { Hono } from "hono";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import type { LogbookResponse } from "@raceiq/shared/racing/laps/logbook";
import { getLogbookVisits } from "@raceiq/backend-core/db/logbook-queries";

export const logbookRoutes = new Hono()
  .get("/api/logbook", async (c) => {
    const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameId.success) return c.json({ error: "Missing or invalid X-Game-Id" }, 400);
    const response: LogbookResponse = { visits: await getLogbookVisits(gameId.data) };
    return c.json(response, 200);
  });
