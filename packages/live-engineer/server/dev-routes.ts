import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { z } from "zod";
import phraseCatalog from "../assets/phrases/catalog.json";
import fullLineCatalog from "@raceiq/live-engineer-core/contracts/full-lines.json";
import { createLiveEngineerVoiceLine, isOpponentPaceRenderParametersV1, isLiveEngineerCalloutMessageV3, type OpponentPaceTextKeyV1, type SpotterTextKeyV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import { getLiveEngineerCalloutLanguage } from "@raceiq/runtime-config/settings";
import { isSpotterStateV1 } from "@raceiq/live-engineer-core/contracts/spotter-contracts";
import { renderLapTime, renderOpponentLapPace, renderOpponentPace, renderPreviewLine, renderSpotter } from "@raceiq/live-engineer-core/live-engineer-renderer";
import { renderRadioWav } from "./radio/index";
import type { LiveEngineerTtsEngine } from "./tts-engine";

const previewLineIds: Record<string, true> = Object.fromEntries(fullLineCatalog.filter((line) => line.kind === "preview-line").map((line) => [line.lineId, true]));
const RadioRenderBody = z.object({ text: z.string().min(1).max(500), radioStatic: z.boolean() });
export interface LiveEngineerDevRouteOptions {
  broadcast: (message: Record<string, unknown>) => void;
}
export function createLiveEngineerDevRoutes({ broadcast }: LiveEngineerDevRouteOptions) {
const liveEngineerRoutes = new Hono();
liveEngineerRoutes.get("/api/dev/live-engineer/catalog", (c) => {
  if (process.env.NODE_ENV === "production") return c.notFound();
  return c.json(phraseCatalog);
});

liveEngineerRoutes.post("/api/dev/live-engineer/preview", async (c) => {
  const body = await c.req.json().catch(() => null) as Record<string, unknown> | null;
  const now = Date.now();
  const language = getLiveEngineerCalloutLanguage();
  if (body?.kind === "lap-time") {
    const rendered = renderLapTime(Number(body.lapTimeMs), undefined, { language });
    if (!rendered.segmentIds.length) return c.json({ error: "unsupported spoken value" }, 400);
    return c.json({ type: "live-engineer-lap-time-preview", text: rendered.text, voiceLine: { segmentIds: rendered.segmentIds } });
  }
  if (body?.kind === "opponent-lap-pace") {
    const voiceMode = body.voiceMode === "exact-response" ? "exact-response" : body.voiceMode === "automatic" ? "automatic" : null;
    if (!voiceMode) return c.json({ error: "invalid voice mode" }, 400);
    const rendered = renderOpponentLapPace({
      relation: "within-class-pace",
      scope: "class",
      playerLapNumber: Number(body.playerLapNumber ?? 1),
      playerLapTimeMs: Number(body.playerLapTimeMs ?? 60_400),
      benchmarkLapTimeMs: Number(body.benchmarkLapTimeMs ?? 60_000),
      deltaMs: Number(body.deltaMs ?? 400),
      benchmarkKind: "session-best",
    }, { voiceMode, language });
    if (!rendered.segmentIds.length) return c.json({ error: "unsupported spoken value" }, 400);
    return c.json({ type: "live-engineer-opponent-lap-pace-preview", text: rendered.text, voiceLine: { segmentIds: rendered.segmentIds, mode: voiceMode } });
  }
  if (body?.kind === "preview-line" && typeof body.lineId === "string" && previewLineIds[body.lineId] === true) {
    const rendered = renderPreviewLine(body.lineId as Parameters<typeof renderPreviewLine>[0], { language });
    return c.json({ type: "live-engineer-preview-line", text: rendered.text, lineId: rendered.lineId });
  }
  if (body && isSpotterStateV1(body.state)) {
    const rendered = renderSpotter(body.state, { language });
    const candidateId = `dev/${now}/spotter/${body.state}`;
    const message = { type: "live-engineer-callout" as const, protocolVersion: 3 as const, decisionId: `${candidateId}/spotter-v1`, candidateId, family: "spotter" as const, sessionId: "dev", timelineEpoch: 1, sourceSequence: now, priority: "normal" as const, createdSessionTimeMs: now, expiresSessionTimeMs: now + 2_000, render: { renderingVersion: "spotter-v1" as const, textKey: rendered.textKey as SpotterTextKeyV1, parameters: { state: body.state, overlapCount: Number(body.overlapCount ?? 1) } } };
    if (!isLiveEngineerCalloutMessageV3(message)) return c.json({ error: "renderer produced invalid spotter message" }, 500);
    broadcast(message as unknown as Record<string, unknown>);
    // The dev panel plays previews locally; sending the voice line to the radio too would speak it a second time.
    const line = rendered.segmentIds.length ? createLiveEngineerVoiceLine(message, rendered.segmentIds, rendered.text, { mode: "automatic" }) : null;
    return c.json({ ...message, text: rendered.text, voiceLine: line });
  }
  if (!body || !isOpponentPaceRenderParametersV1(body)) return c.json({ error: "invalid render parameters" }, 400);
  const voiceMode = body.voiceMode === "exact-response" ? "exact-response" : body.voiceMode === "automatic" ? "automatic" : null;
  if (!voiceMode) return c.json({ error: "invalid voice mode" }, 400);
  const rendered = renderOpponentPace(body, { voiceMode, language });
  if (!rendered.segmentIds.length) return c.json({ error: "unsupported spoken value" }, 400);
  const candidateId = `dev/${now}/${body.relation}`;
  const message = { type: "live-engineer-callout" as const, protocolVersion: 3 as const, decisionId: `${candidateId}/opponent-pace-v1`, candidateId, family: "opponent-pace" as const, sessionId: "dev", timelineEpoch: 1, sourceSequence: now, priority: "normal" as const, createdSessionTimeMs: now, expiresSessionTimeMs: now + 12_000, render: { renderingVersion: "opponent-pace-v1" as const, textKey: rendered.textKey as OpponentPaceTextKeyV1, parameters: body } };
  if (!isLiveEngineerCalloutMessageV3(message)) return c.json({ error: "renderer produced invalid pace message" }, 500);
  broadcast(message as unknown as Record<string, unknown>);
  const line = createLiveEngineerVoiceLine(message, rendered.segmentIds, rendered.text, { mode: voiceMode, ...(voiceMode === "exact-response" ? { requestId: `dev/${now}` } : {}) } as never);
  return c.json({ ...message, text: rendered.text, voiceLine: line });
});
return liveEngineerRoutes;
}

export interface LiveEngineerRadioRenderRouteOptions {
  synthesize: LiveEngineerTtsEngine["synthesize"];
}

/** Separate from the other dev routes so it can join the app's typed routes. */
export function createLiveEngineerRadioRenderRoutes({ synthesize }: LiveEngineerRadioRenderRouteOptions) {
  return new Hono().post("/api/dev/live-engineer/radio-render", async (c, next) => {
    if (process.env.NODE_ENV === "production") return c.notFound();
    await next();
  }, zValidator("json", RadioRenderBody), async (c) => {
    const { text, radioStatic } = c.req.valid("json");
    const speech = await synthesize(text, c.req.raw.signal);
    if (!speech.ok) return c.json({ error: "unavailable" as const, reason: speech.reason }, 503);
    return new Response(renderRadioWav(speech.wav, { radioStatic }), { headers: { "content-type": "audio/wav", "cache-control": "no-store" } });
  });
}
