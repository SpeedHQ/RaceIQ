import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import type { LiveEngineerVoiceLibrary } from "./voice-library";

const SelectBody = z.object({ voiceId: z.string().min(1).max(100) });

export function createLiveEngineerVoiceRoutes(library: LiveEngineerVoiceLibrary) {
  return new Hono()
    .get("/api/live-engineer/voices", async (c) => c.json(await library.list()))
    .post("/api/live-engineer/voices", async (c) => {
      const form = await c.req.formData().catch(() => null);
      const result = await library.add(form?.get("file"), form?.get("name"));
      if (result.ok) return c.json(result.voice, 201);
      if (result.status === 400) return c.json({ error: result.error }, 400);
      if (result.status === 503) return c.json({ error: result.error, reason: result.reason }, 503);
      return c.json({ error: result.error, detail: result.detail }, 422);
    })
    .put("/api/live-engineer/voices/selected", zValidator("json", SelectBody), async (c) => {
      const result = await library.select(c.req.valid("json").voiceId);
      return result.ok ? c.json({ selectedVoiceId: result.selectedVoiceId }, 200) : c.json({ error: "not-found" as const }, 404);
    })
    .delete("/api/live-engineer/voices/:voiceId", async (c) => {
      const result = await library.remove(c.req.param("voiceId"));
      if (result.ok) return c.body(null, 204);
      return c.json({ error: result.status === 400 ? "not-custom" as const : "not-found" as const }, result.status);
    });
}
