import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import { GameIdSchema } from "@raceiq/shared/games/ids";
import { ENGINEER_QUESTION_MAX_CHARS, type EngineerAskAccepted } from "@raceiq/shared/racing/live/engineer-questions";
import { raceEngineerConversation } from "../runtime/race-engineer";

const AskBody = z.object({ text: z.string().trim().min(1).max(ENGINEER_QUESTION_MAX_CHARS) });

export const raceEngineerAskRoutes = new Hono()
  .post("/api/race-engineer/ask", zValidator("json", AskBody), (c) => {
    const gameId = GameIdSchema.safeParse(c.req.header("X-Game-Id"));
    if (!gameId.success) return c.json({ error: "Missing or invalid X-Game-Id" }, 400);
    const questionId = raceEngineerConversation.ask(c.req.valid("json").text, gameId.data);
    return c.json({ questionId } satisfies EngineerAskAccepted, 202);
  })
  .delete("/api/race-engineer/ask", (c) => {
    raceEngineerConversation.cancel();
    return c.body(null, 204);
  })
  .get("/api/race-engineer/speech/:speechId", (c) => {
    const speech = raceEngineerConversation.openSpeech(c.req.param("speechId"));
    if (!speech) return c.json({ error: "Speech not found" }, 404);
    return new Response(speech, { headers: { "Content-Type": "audio/wav", "Cache-Control": "no-store" } });
  });
