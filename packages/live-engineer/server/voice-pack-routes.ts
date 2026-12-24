import { Hono, type Context } from "hono";
import { LIVE_ENGINEER_CALLOUT_LANGUAGES, type LiveEngineerCalloutLanguage } from "@raceiq/shared/platform/i18n/callout-languages";
import type { LiveEngineerVoicePackService } from "./voice-pack-service";

function parseLanguage(value: unknown): LiveEngineerCalloutLanguage | null {
  return LIVE_ENGINEER_CALLOUT_LANGUAGES.find((language) => language === value) ?? null;
}

async function respondStatuses(c: Context, service: LiveEngineerVoicePackService): Promise<Response> {
  c.header("Cache-Control", "no-store");
  try { return c.json(await service.getStatuses()); }
  catch { return c.json({ error: "voice-package-status-failed" }, 500); }
}

async function respondStatus(c: Context, service: LiveEngineerVoicePackService): Promise<Response> {
  c.header("Cache-Control", "no-store");
  try { return c.json(await service.getStatus()); }
  catch { return c.json({ error: "voice-package-status-failed" }, 500); }
}

export function createLiveEngineerVoicePackRoutes(service: LiveEngineerVoicePackService) {
  return new Hono()
    .get("/api/live-engineer/voice-pack", (c) => respondStatus(c, service))
    .post("/api/live-engineer/voice-pack/check", async (c) => {
      c.header("Cache-Control", "no-store");
      try {
        const status = await service.check();
        return status.updateError ? c.json({ error: "voice-package-check-failed", status }, 502) : c.json(status);
      }
      catch (error) {
        if (error instanceof Error && error.message === "feature-disabled") return c.json({ error: "feature-disabled" }, 403);
        return respondStatus(c, service);
      }
    })
    .post("/api/live-engineer/voice-pack/install", async (c) => {
      c.header("Cache-Control", "no-store");
      const body: unknown = await c.req.json().catch(() => null);
      const requested = body && typeof body === "object" ? (body as Record<string, unknown>).language : undefined;
      const language = requested === undefined ? undefined : parseLanguage(requested);
      if (language === null) return c.json({ error: "invalid-language" }, 400);
      try { return c.json(await service.install(language)); }
      catch (error) {
        if (error instanceof Error && error.message === "feature-disabled") return c.json({ error: "feature-disabled" }, 403);
        if (error instanceof Error && error.message === "install-in-progress") return c.json({ error: "install-in-progress" }, 409);
        return c.json({ error: "voice-package-install-failed" }, 502);
      }
    })
    .get("/api/live-engineer/voice-packs", (c) => respondStatuses(c, service))
    .post("/api/live-engineer/voice-packs/check", async (c) => {
      c.header("Cache-Control", "no-store");
      try { return c.json(await service.checkAll()); }
      catch (error) {
        if (error instanceof Error && error.message === "feature-disabled") return c.json({ error: "feature-disabled" }, 403);
        return respondStatuses(c, service);
      }
    })
    .post("/api/live-engineer/voice-packs/update", async (c) => {
      c.header("Cache-Control", "no-store");
      try { return c.json(await service.updateAll()); }
      catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message === "feature-disabled") return c.json({ error: "feature-disabled" }, 403);
        if (message === "install-in-progress") return c.json({ error: "install-in-progress" }, 409);
        return c.json({ error: "voice-package-install-failed" }, 502);
      }
    })
    .delete("/api/live-engineer/voice-packs/:language", async (c) => {
      c.header("Cache-Control", "no-store");
      const language = parseLanguage(c.req.param("language"));
      if (!language) return c.json({ error: "invalid-language" }, 400);
      try { return c.json(await service.remove(language)); }
      catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (message === "active-language") return c.json({ error: "active-language" }, 409);
        if (message === "install-in-progress") return c.json({ error: "install-in-progress" }, 409);
        if (message === "not-installed") return c.json({ error: "not-installed" }, 404);
        return c.json({ error: "voice-package-remove-failed" }, 500);
      }
    });
}
