import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { listEvents } from "../store";

const EventsQuery = z.object({
  sessionId: z.coerce.number().int().positive(),
  source: z.enum(["race-strategy", "race-engineer"]).optional(),
});

export const eventRoutes = new Hono()
  .get("/api/events", zValidator("query", EventsQuery, (result, c) => {
    if (!result.success) return c.json({ error: "Invalid events query", code: "INVALID_EVENTS_QUERY" }, 400);
  }), async (c) => c.json(await listEvents(c.req.valid("query"))));
