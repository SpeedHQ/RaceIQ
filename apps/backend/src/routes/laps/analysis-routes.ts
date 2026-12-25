import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";

import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { deleteAnalysis } from "@raceiq/db/analysis-queries";
import type { AlternateLapAnalysis } from "@raceiq/assistant/ai/generate-lap-analysis";
import { generateLapAnalysis } from "../../ai/generate-lap-analysis";
import { toClientAiError } from "@raceiq/assistant/ai/provider-error";
import {
  beginAnalysisRun,
  finishAnalysisRun,
  getAnalysisRun,
} from "@raceiq/assistant/ai/analysis-run-registry";
import { AnalyseQuerySchema } from "./support";
import { isTrustedLocalRequest } from "../../runtime/http-access";
import { createCodexLapAnalysis } from "../../ai/codex/lap-analysis";
import { z } from "zod";

const LapAnalyseQuerySchema = AnalyseQuerySchema.extend({ provider: z.literal("codex").optional() });
const codexUnavailable = "Install Codex CLI 0.164.0 on this computer, then run codex login and sign in with ChatGPT.";

const analysisRunKey = (lapId: number) => `lap-analysis:${lapId}`;

export const createAnalysisRoutes = (resolveCodex: () => AlternateLapAnalysis | null = createCodexLapAnalysis) => new Hono()
  .get("/api/laps/:id/analyse/codex-availability", zValidator("param", IdParamSchema), (c) => c.json(
    { available: isTrustedLocalRequest(c.req.raw) },
    200,
    { "Cache-Control": "no-store" },
  ))
  .get("/api/laps/:id/analyse/status", zValidator("param", IdParamSchema), (c) => {
    const { id } = c.req.valid("param");
    const run = getAnalysisRun(analysisRunKey(id));
    if (!run) return c.json({ status: "none" as const });
    if (run.status === "active") return c.json({ status: "active" as const });
    if (run.status === "failed") {
      return c.json({ status: "failed" as const, error: run.error ?? "Analysis failed" });
    }
    return c.json({ status: "finished" as const });
  })
  .post(
    "/api/laps/:id/analyse",
    zValidator("param", IdParamSchema),
    zValidator("query", LapAnalyseQuerySchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const { regenerate, cacheOnly, provider } = c.req.valid("query");
      const wantsCodex = provider === "codex" && !cacheOnly;
      if (wantsCodex && !isTrustedLocalRequest(c.req.raw, true)) {
        return c.json({ error: "Codex lap analysis is available only on this computer." }, 403);
      }
      const alternate = wantsCodex ? resolveCodex() : undefined;
      if (alternate === null) return c.json({ error: codexUnavailable }, 400);

      // Cache-only requests and normal non-regenerate requests never start
      // another model call for a current report. Cache-only reads also serve
      // outdated reports (flagged) so upgrades do not hide saved reports; a
      // default request replaces an outdated report instead.
      if ((!regenerate && !wantsCodex) || cacheOnly) {
        const cached = await generateLapAnalysis(id, { cacheOnly: true });
        if (cached.error) {
          const status: 404 | 400 = cached.error === "Lap not found" ? 404 : 400;
          return c.json({ error: cached.error }, status);
        }
        if (cacheOnly || (cached.cached && !cached.outdated)) return c.json(cached);
      }

      // Validate lap and provider configuration before reserving the detached
      // run. This keeps missing-lap errors synchronous and prevents a run
      // status from being left active when no model can be selected.
      const preflight = await generateLapAnalysis(id, {
        regenerate: true,
        cacheOnly: true,
        preflight: true,
        alternate,
      });
      if (preflight.error) {
        const status: 404 | 400 = preflight.error === "Lap not found" ? 404 : 400;
        return c.json({ error: preflight.error }, status);
      }

      const key = analysisRunKey(id);
      const run = beginAnalysisRun(key);
      if (!run) return c.json({ status: "active" as const }, 409);

      const encoder = new TextEncoder();
      const writeEvent = (
        controller: ReadableStreamDefaultController<Uint8Array>,
        event: unknown,
      ) => {
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          // Client disconnected; detached generation still finishes and caches.
        }
      };

      const readable = new ReadableStream<Uint8Array>({
        async start(controller) {
          const keepAlive = setInterval(() => writeEvent(controller, { type: "ping" }), 200_000);
          try {
            const result = await generateLapAnalysis(id, { regenerate: true, alternate });
            if (result.error) {
              writeEvent(controller, { type: "error", message: result.error });
              finishAnalysisRun(key, result.error);
            } else {
              writeEvent(controller, {
                type: "result",
                analysis: result.analysis,
                cached: result.cached,
                usage: result.usage,
                cornerFracs: result.cornerFracs,
                hasTune: result.hasTune,
              });
              finishAnalysisRun(key);
            }
          } catch (error) {
            const aiError = toClientAiError(error);
            console.error("[AI] Analysis failed:", aiError.message);
            writeEvent(controller, { type: "error", ...aiError });
            finishAnalysisRun(key, aiError.message);
          } finally {
            clearInterval(keepAlive);
            try {
              controller.close();
            } catch {
              // Stream may already be closed after client disconnect.
            }
          }
        },
      });

      return new Response(readable, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-cache",
          "Transfer-Encoding": "chunked",
        },
      });
    },
  )
  .delete(
    "/api/laps/:id/analyse",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      try {
        await deleteAnalysis(id);
      } catch (error) {
        console.error("[AI] Failed to clear analysis:", error);
      }
      return c.json({ ok: true });
    },
  );

export const analysisRoutes = createAnalysisRoutes();
