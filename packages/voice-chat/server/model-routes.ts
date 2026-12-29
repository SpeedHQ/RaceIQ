import { Hono } from "hono";
import type { SpeechModelService } from "./model-installer";

export function createVoiceChatModelRoutes(models: SpeechModelService) {
  return new Hono()
    .get("/api/voice-chat/models", (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(models.status());
    })
    .post("/api/voice-chat/models/install", (c) => {
      c.header("Cache-Control", "no-store");
      return c.json(models.install());
    });
}
