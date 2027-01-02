import { cornerInputSummary } from "@raceiq/assistant/ai/driver-inputs";
import { loadRepresentativeLap } from "../experiments/representative-lap";
import { bindLapScope } from "@raceiq/assistant/mastra/tools/lap-scope";
import { bindCornerCoaching } from "../ai/corner-coaching";
import { loadLapCauses } from "../ai/lap-causes";
import { defaultModelFor } from "@raceiq/assistant/ai/provider-capabilities";
import { endpointRequiresModel } from "@raceiq/shared/integrations/ai/providers";
import { getActiveRun, reserveChatRun, buildReplayStream, finishRun } from "@raceiq/assistant/ai/chat-run-registry";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { IdParamSchema } from "@raceiq/shared/platform/http/route-schemas";
import { gateChatImages } from "@raceiq/shared/integrations/ai/chat-vision";
import { CHATGPT_SUBSCRIPTION_ERROR_STATUS, chatGptRecoveryMessage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import type { ChatGptRequestUsage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { AiProviderError, unsupportedOperationMessage } from "@raceiq/assistant/ai/provider-error";
import type { GameId } from "@raceiq/shared/games/ids";
import { getLapById } from "@raceiq/backend-core/db/lap-read-queries";
import { telemetryToSymptoms } from "@raceiq/backend-core/ai/tune-symptoms";
import { resolveLapCorners } from "../tracks/corner-resolution";
import { requestedThreadId } from "./chat-threads";
import { symptomsToIssues } from "@raceiq/backend-core/ai/tune-issues";
import { setLiveIssuesEnabled } from "@raceiq/backend-core/telemetry/live-pipeline";
import { loadSettings } from "@raceiq/runtime-config/settings";
import {
  getChatMemory,
  tuneSessionThreadId,
  CHAT_RESOURCE_ID,
  chatMemoryOptions,
  resolveActiveThread,
  buildChatExport,
  chatMemoryMessagesToUiMessages,
  getChatSystemPrompt,
  ensureSystemPrompt,
  deleteChatLineage,
} from "@raceiq/assistant/ai/chat-agent";
import { buildChatStreamOptions } from "@raceiq/assistant/ai/chat-stream-options";
import { startDetachedAgentTurn } from "@raceiq/assistant/ai/agent-stream";
import { CHAT_TURN_CONTEXT_KEY, CHAT_TURN_MESSAGES_KEY, sanitizeChatHistoryMessages } from "@raceiq/assistant/ai/chat-message-context";
import { createUIMessageStreamResponse } from "ai";
import { sessionAgentForFocus } from "../ai/agents";
import { DEFAULT_EXPERIMENT_FOCUS, type ExperimentFocus } from "@raceiq/shared/racing/experiments/focus";
import { buildSetupEngineerSystemPrompt } from "../mastra/agents/setup-engineer";
import { NO_SETUP_CONTEXT_KEY } from "@raceiq/assistant/mastra/agents/setup-engineer";
import { RequestContext } from "@mastra/core/request-context";
import { configureAiProviderEnvironment } from "@raceiq/assistant/ai/openai-compatible-provider";
import { setupEngineerTurnWorkflow } from "../mastra/workflows/setup-engineer-turn";
import { resolveExperimentChatBranch } from "../experiments/chat-branch-context";
import { Cause, Effect, Exit } from "effect";
import { Hono } from "hono";
import { EXPERIMENT_CHAT_BRANCH_CONTEXT_KEY } from "../mastra/tools/setup-engineer-request-context";
import { resolveAi } from "@raceiq/assistant/ai/ai-runtime";
import { createModelContext } from "@raceiq/assistant/ai/model-provider";
import { ChatGptAccountError } from "@raceiq/shared/integrations/ai/chatgpt-subscription";

const chatRunHeads = new WeakMap<object, number | null>();

const LiveAnalysisSchema = z.object({
  enabled: z.boolean(),
});


const TuneChatBodySchema = z.object({
  messages: z.array(z.any()),
  voice: z.boolean().optional(),
  headVersionId: z.number().int().positive().nullable(),
  // Compact text summary of whatever lap review the driver currently has open
  // in the Review Laps dashboard. It is explicitly supplementary to branch
  // evidence and cannot redefine the active version or its attached laps.
  extendedContext: z.string().max(8000).optional(),
});

// Setup-file guard, session-symptom, and applied-changes-markdown helpers
// (formerly local) now live in ../ai/setup-engineer-context — the Setup
// Engineer tools (mastra/tools/setup-engineer.ts) share the exact same
// implementations via loadActiveExperimentContext, so /chat and the tools can't
// disagree about what "the active setup" is.


export const tuneChatRoutes = new Hono()
  .get("/api/laps/:id/issues",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const lap = await getLapById(id);
      if (!lap) return c.json({ error: "Lap not found" }, 404);

      const packets = lap.telemetry;
      if (packets.length < 30) return c.json([]);

      const corners = await resolveLapCorners(lap.trackId, lap.gameId, packets);
      const symptoms = telemetryToSymptoms(packets, corners);
      const issues = symptomsToIssues(symptoms, lap.lapNumber);
      return c.json(issues);
    }
  )

  // GET /api/laps/:id/causes — what could explain each symptom in /issues.
  .get("/api/laps/:id/causes",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { signal } = c.req.raw;
      const exit = await Effect.runPromiseExit(loadLapCauses(c.req.valid("param").id), { signal });
      if (Exit.isSuccess(exit)) return exit.value ? c.json(exit.value) : c.json({ error: "Lap not found" }, 404);
      if (signal.aborted) return c.json({ error: "Request was cancelled." }, 408);
      console.error("[LapCauses]", Cause.squash(exit.cause));
      return c.json({ error: "Could not analyse this lap" }, 500);
    }
  )

  // POST /api/live-analysis — toggle the pipeline's live transient issue
  // detector (Phase 4). Off by default: costs nothing extra per packet and
  // omits _liveIssues from the WS broadcast entirely.
  .post("/api/live-analysis",
    zValidator("json", LiveAnalysisSchema),
    async (c) => {
      const { enabled } = c.req.valid("json");
      setLiveIssuesEnabled(enabled);
      return c.json({ enabled });
    }
  )

  // ─── Tuning sessions (Setup Engineer front door, plan §6a) ─────────────────

  // GET /api/experiments?gameId= — list the driver's tuning sessions.
  .get("/api/experiments/:id/chat",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      try {
        const memory = getChatMemory();
        const threadId = await requestedThreadId(tuneSessionThreadId(id), c.req.query("gen"));
        const thread = await memory.getThreadById({ threadId });
        if (!thread) return c.json({ messages: [] });
        const raw = (await memory.recall({ threadId })).messages ?? [];
        const systemPrompt = await getChatSystemPrompt(threadId, memory as unknown as Parameters<typeof getChatSystemPrompt>[1]);
        if (c.req.query("export") === "1") return c.json(buildChatExport(systemPrompt, raw));
        const uiMessages = sanitizeChatHistoryMessages(chatMemoryMessagesToUiMessages(raw));
        return c.json({ messages: uiMessages });
      } catch (err: any) {
        console.error("[TuneChat] Failed to load messages:", err.message);
        return c.json({ messages: [] });
      }
    }
  )

  // POST /api/experiments/:id/chat — send a message (streaming NDJSON).
  // Builds a fresh Setup Engineer Agent bound to this session's tools; the
  // agent decides for itself when to call get_setup / get_symptoms /
  // get_version_history / preview_change, and calls apply_changes once the
  // driver confirms (replacing the old separate generate-from-chat POST).
  .post("/api/experiments/:id/chat",
    zValidator("param", IdParamSchema),
    zValidator("json", TuneChatBodySchema),
    async (c) => {
      const { id } = c.req.valid("param");
      const { messages, extendedContext, headVersionId, voice } = c.req.valid("json");

      // Hard gate before branch resolution, message persistence, run admission,
      // or streaming. The stored chat model is read with no default: an
      // image-bearing turn must never reach an implicitly chosen model.
      const settings = loadSettings();
      const imageGate = gateChatImages(settings.chatProvider, settings.chatModel, messages);
      if (!imageGate.allowed) {
        const error = imageGate.capability === "unsupported"
          ? "This chat model does not support images. Remove the image or choose a verified image-capable chat model."
          : "Image support for this chat model is unknown. Remove the image or choose a verified image-capable chat model.";
        return c.json({ error }, 400);
      }

      // Resolve UI's checked-out branch before thread creation, persistence,
      // provider selection, or agent startup.
      const resolved = await resolveExperimentChatBranch(id, headVersionId);
      if (!resolved.ok) return c.json({ error: resolved.error, code: resolved.code }, resolved.status);
      const branch = resolved.branch;
      const session = branch.session;
      const threadId = await resolveActiveThread(tuneSessionThreadId(id));
      const activeRun = getActiveRun(threadId);
      if (activeRun) {
        const activeHead = chatRunHeads.get(activeRun);
        if (!chatRunHeads.has(activeRun) || activeHead !== headVersionId) {
          return c.json({
            error: "A chat turn is still running for a different or unknown experiment version. Wait for it to finish before changing branches.",
            code: "experiment_chat_run_branch_conflict",
          }, 409);
        }
      }

      const gameId = session.gameId as GameId;
      if (gameId !== "acc" && gameId !== "ac-evo" && gameId !== "lmu" && gameId !== "f1-2025") {
        return c.json({ error: "The setup engineer only supports ACC, AC-EVO, LMU and F1 2025" }, 400);
      }

      // Which specialist answers is decided by the experiment's focus column —
      // a switch, not a coordinator agent inferring a route the driver already
      // set with the workspace switcher. Both agents share this session's
      // thread, so flipping focus mid-conversation keeps the history continuous
      // (the switch happens *inside* the conversation).
      //
      // Authority is split by tool availability, not by prompt etiquette: only
      // the engineer has apply_changes, only the coach has record_drill.
      const focus = (session.focus as ExperimentFocus | null) ?? DEFAULT_EXPERIMENT_FOCUS;
      const agent = await sessionAgentForFocus(focus);
      // Bind admission before any awaited persistence/workflow work can race another head.
      const { run, isNew } = reserveChatRun(threadId);
      if (!isNew) {
        const response = createUIMessageStreamResponse({ stream: buildReplayStream(run) });
        response.headers.set("x-resumable-stream-id", run.runId);
        return response;
      }
      chatRunHeads.set(run, headVersionId);
      try {
      const reqCtx = new RequestContext();
      const subscriptionUsage: (ChatGptRequestUsage | null)[] | undefined = settings.chatProvider === "chatgpt-subscription" ? [] : undefined;
      if (subscriptionUsage) {
        try {
          createModelContext(await resolveAi("chat", settings, undefined, (usage) => subscriptionUsage.push(usage)), reqCtx);
        } catch (error) {
          finishRun(run);
          const code = error instanceof ChatGptAccountError ? error.code
            : error instanceof AiProviderError ? (error.statusCode === 403 ? "forbidden" : "model_unavailable")
            : "upstream_unavailable";
          const message = error instanceof AiProviderError ? error.message
            : chatGptRecoveryMessage(error) ?? "ChatGPT did not complete the request. Try again.";
          return c.json({ code, error: message }, CHATGPT_SUBSCRIPTION_ERROR_STATUS[code]);
        }
      }
      // Persist the incoming user message NOW, not at turn end. Mastra's
      // memory only writes the turn's messages when the stream finishes, so a
      // reload mid-turn made the just-sent user message vanish from history
      // until the assistant reply landed. Reuse the client's UIMessage id —
      // Mastra saveMessages upserts by id, so the trailing turn-end save
      // doesn't duplicate the row.
      try {
        const lastUser = [...messages].reverse().find((m: any) => m.role === "user") as any;
        const text = ((lastUser?.parts ?? []) as any[])
          .filter((p) => p?.type === "text")
          .map((p) => p.text ?? "")
          .join("");
        if (lastUser && text.trim()) {
          const mem = getChatMemory();
          if (!(await mem.getThreadById({ threadId }))) {
            await mem.createThread({ threadId, resourceId: CHAT_RESOURCE_ID });
          }
          await mem.saveMessages({
            messages: [{
              id: lastUser.id ?? crypto.randomUUID(),
              role: "user",
              createdAt: new Date(),
              threadId,
              resourceId: CHAT_RESOURCE_ID,
              type: "text",
              content: { format: 2, parts: [{ type: "text", text }], content: text },
            } as any],
          });
        }
      } catch (err: any) {
        console.error("[SetupEngineer] early user-message persist failed:", err?.message);
      }

      const sessionSystemPrompt = buildSetupEngineerSystemPrompt({
        gameId,
        sessionId: id,
        carName: session.carName,
        trackName: session.trackName,
        sessionName: session.name,
        focus,
      });
      await ensureSystemPrompt(threadId, sessionSystemPrompt);

      // Deterministic prerequisite gathering — force the read side (setup,
      // symptoms, track conditions, history) via the registered Mastra workflow
      // so the model always has current context and never has to call a read
      // tool or supply a session id. Studio-observable.
      reqCtx.set("gameId", gameId);
      reqCtx.set("sessionId", id);
      reqCtx.set(EXPERIMENT_CHAT_BRANCH_CONTEXT_KEY, branch);
      bindLapScope(reqCtx, branch.lapIds, gameId);
      reqCtx.set(NO_SETUP_CONTEXT_KEY, !branch.setupContext.ok);
      if (focus === "driver") bindCornerCoaching(reqCtx, { branchLaps: branch.laps });
      let gatheredContext: string;
      try {
        const prereqRun = await setupEngineerTurnWorkflow.createRun();
        const prereqResult = await prereqRun.start({ inputData: { sessionId: id }, requestContext: reqCtx });
        if (prereqResult.status !== "success") {
          finishRun(run);
          return c.json({ error: "Could not gather grounded experiment context. Refresh and retry.", code: "branch_context_unavailable" }, 500);
        }
        gatheredContext = prereqResult.result.context;
      } catch (err: unknown) {
        console.error("[SetupEngineer] prereq workflow failed:", err instanceof Error ? err.message : String(err));
        finishRun(run);
        return c.json({ error: "Could not gather grounded experiment context. Refresh and retry.", code: "branch_context_unavailable" }, 500);
      }
      try {
        const representative = await loadRepresentativeLap(id, { lapIds: branch.lapIds });
        if (representative) {
          const corners = await resolveLapCorners(representative.trackId, representative.gameId, representative.telemetry);
          gatheredContext += `\nRepresentative lap ${representative.id}:` + cornerInputSummary(representative.telemetry, corners);
        } else gatheredContext += "\nCorner driver inputs unavailable: no eligible lap on this branch.";
      } catch (err: unknown) {
        console.error("[SetupEngineer] corner input summary failed:", err instanceof Error ? err.message : String(err));
        gatheredContext += "\nCorner driver inputs unavailable: representative lap could not be loaded.";
      }

      // Provider/key/model plumbing — inlined from startChatStream (see
      // ../ai/chat-stream.ts) since this route no longer uses the shared
      // NDJSON helper (assistant-ui speaks the AI SDK v5 UI-message-stream
      // protocol instead). Keep this block in sync with chat-stream.ts if
      // the provider matrix changes.
      const chatProvider = settings.chatProvider;
      if (!chatProvider) {
        finishRun(run);
        return c.json({ error: "No AI provider selected. Choose one in Settings → AI Chat." }, 400);
      }
      if (!settings.chatModel && endpointRequiresModel(chatProvider, settings.localEndpoint)) {
        finishRun(run);
        return c.json({ error: "No AI model selected. Choose one in Settings → AI Chat." }, 400);
      }
      await configureAiProviderEnvironment(chatProvider, settings.localEndpoint || "http://localhost:1234/v1");

      // Same model-label fallback chain chat-stream.ts uses, so thinking support
      // is detected off the model that will actually run.
      const chatModelLabel = settings.chatModel
        || (defaultModelFor(chatProvider));

      // Captured before the turn runs so the onFinish reasoning-patch below can
      // tell *this* turn's freshly-saved assistant row apart from any earlier
      // one (Mastra stamps createdAt at save time, so the new row's createdAt is
      // always >= this) — avoids racing/patching a previous turn's message.
      const turnStartedAt = Date.now();

      // Keep route context server-side; Mastra agent owns system instructions.
      const branchEvidenceScope =
        `CURRENT EVIDENCE BRANCH: ${branch.headVersionId == null
          ? "base/unversioned setup (no checked-out version)"
          : `version ${branch.activeVersion?.version ?? "?"} (id ${branch.headVersionId}, "${branch.activeVersion?.label ?? "unlabeled"}")`}.
Exact attached lap IDs: ${branch.lapIds.length ? branch.lapIds.join(", ") : "none"}.
Only these IDs are current evidence. Empty/undriven branches have no attached evidence laps; never substitute baseline, ancestor, sibling, or session laps. Historical versions are history only.`;
      const turnContext = [
        sessionSystemPrompt,
        branchEvidenceScope,
        focus === "driver" && branch.laps.length ? `Driver-visible lap numbers and their tool IDs: ${branch.laps.map(lap => `Lap ${lap.lapNumber} (lapId ${lap.id}, recording ${lap.sessionId})`).join("; ")}. Resolve the requested lap number here, not from the ID list. If ambiguous, ask which recording.` : null,
        gatheredContext,
        extendedContext ? `SUPPLEMENTAL LAP REVIEW (does not change current branch evidence):\n${extendedContext}` : null,
      ]
        .filter(Boolean)
        .join("\n\n");
      reqCtx.set(CHAT_TURN_CONTEXT_KEY, turnContext);
      reqCtx.set(CHAT_TURN_MESSAGES_KEY, messages);
      const stream = await agent.stream(messages, {
        ...chatMemoryOptions(threadId),
        requestContext: reqCtx,
        abortSignal: run.abortController.signal,
        ...buildChatStreamOptions(chatProvider, chatModelLabel, settings, voice),
      });

        startDetachedAgentTurn(run, {
          agentStream: stream,
          originalMessages: messages,
          memory: getChatMemory(),
          threadId,
          turnStartedAt,
          subscriptionUsage,
          abortSignal: run.abortController.signal,
        });

      // Same replay-then-live-tail stream the reconnect endpoint serves —
      // identical code path, so a fresh POST and a later reconnect are
      // indistinguishable to the client's transport.
      const response = createUIMessageStreamResponse({ stream: buildReplayStream(run) });
      response.headers.set("x-resumable-stream-id", run.runId);
      return response;
      } catch (error) {
        finishRun(run);
        const unsupported = unsupportedOperationMessage(error);
        if (unsupported) return c.json({ error: unsupported }, 409);
        throw error;
      }
    }
  )

  // DELETE /api/experiments/:id/chat — clear the thread.
  .delete("/api/experiments/:id/chat",
    zValidator("param", IdParamSchema),
    async (c) => {
      const { id } = c.req.valid("param");
      try {
        await deleteChatLineage(tuneSessionThreadId(id));
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[TuneChat] Failed to clear thread:", message);
        return c.json({ error: message }, 500);
      }
      return c.json({ ok: true });
    }
  )
