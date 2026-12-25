import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { LiveEngineerTtsEngine } from "./tts-engine";

const TtsBody = z.object({ text: z.string().min(1).max(500) });

export function createLiveEngineerTtsRoutes(engine: LiveEngineerTtsEngine) {
  return new Hono()
    .get("/api/live-engineer/tts", (c) => c.json(engine.warm()))
    .post("/api/live-engineer/tts", zValidator("json", TtsBody), async (c) => {
      const result = await engine.synthesize(c.req.valid("json").text);
      if (result.ok) {
        return new Response(result.wav, {
          status: 200,
          headers: { "content-type": "audio/wav", "cache-control": "no-store" },
        });
      }
      return c.json({ error: "unavailable" as const, reason: result.reason }, 503);
    })
    .post("/api/live-engineer/tts/stream", zValidator("json", TtsBody), async (c) => {
      const result = await engine.synthesizeStream(c.req.valid("json").text, c.req.raw.signal);
      if (result.ok) {
        return new Response(result.stream, {
          status: 200,
          headers: { "content-type": "audio/wav", "cache-control": "no-store" },
        });
      }
      if (result.error === "preempted") return c.json({ error: "preempted" as const }, 409);
      return c.json({ error: "unavailable" as const, reason: result.reason }, 503);
    });
}
