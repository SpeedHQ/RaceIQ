/**
 * Lap Chat — free-form conversational persona for a single lap.
 *
 * Used by the per-lap chat (POST /api/laps/:id/chat). Has Mastra memory so the
 * driver can ask follow-up questions and the model remembers earlier turns.
 */
import { agentToolRegistry, type ExtraTools } from "../tools/agent-tool-registry";
import { Agent } from "@mastra/core/agent";
import type { Processor } from "@mastra/core/processors";
import { getChatTurnContext, getLatestChatTurnText } from "@raceiq/assistant/ai/chat-message-context";
import { getChatMemory } from "@raceiq/assistant/ai/chat-agent";
import { getModel } from "@raceiq/assistant/ai/model-provider";
import type { ResolveLapCorners } from "@raceiq/assistant/mastra/tools/corner-metrics";
import type { GenerateLapAnalysis } from "@raceiq/assistant/mastra/tools/lap-analysis";
import { CHAT_TONE_PROMPT, CORNER_COACHING_FORMAT, DELTA_TABLE_PROMPT, LMU_SETUP_KNOWLEDGE_PROMPT, TRACK_GUIDE_PROMPT } from "@raceiq/shared/integrations/ai/prompt-snippets";
import { DEEPSEEK_AGENT_DEFAULTS } from "@raceiq/assistant/mastra/model";
import { cornerAnswerRules, cornerCoachingStep, isGeneralPaceQuestion } from "../tools/corner-coaching";
import { lapOverviewContextKey, lapOverviewTools } from "../tools/segment-gaps";

const LAP_CHAT_INSTRUCTIONS = `You are a senior race engineer answering a driver's questions about one current lap and, when asked, the other laps in its session. Lap context, telemetry summary, and (if available) the previous structured analysis are supplied per request via the system prompt. Be brief, use bullet points where helpful, cite specific numbers with units, and refer to the driver as "you". Do NOT output JSON.

Current request context is authoritative over all earlier chat history, assistant claims, tool results, or cached analysis. When current context includes revised data, use it even if history contains older data; never repeat obsolete values as current.
Answer coaching questions from lap telemetry even when no structured report exists. Only call generate_lap_analysis when the driver explicitly asks to generate a report.

The supplied context covers only the current lap, but other laps in the session are available through tools. When the driver asks about other laps or the session, call list_session_laps, then inspect the relevant laps with get_lap_insights, requesting several laps in parallel in one step. For brake-point or driven-line advice on one of those laps, call get_corner_coaching with that lapId; without a lapId it coaches the current lap. To compare one corner across several laps, pass their lapIds to compare_corner_across_laps in one call. Never say other laps are unavailable unless list_session_laps returned none this turn, even if an earlier reply said so. Say which laps you checked.

For broad coaching, setup and balance questions, start with the measured lap insights and segment gaps. Reuse the supplied overview. Fetch only missing evidence. Findings are automated hints, not confirmed faults. An available empty result means no findings were detected; an unavailable result means the analysis could not be performed. Name the reference lap when citing a gap. Positive target-minus-reference seconds mean slower. Missing timing cannot locate lost time. A gap cannot establish a handling fault. Use focused tools for follow-up evidence, and distinguish any faster individual corner reference from the overview's single reference lap.

${cornerAnswerRules}

${CORNER_COACHING_FORMAT}${DELTA_TABLE_PROMPT}

When asked for racing-line offset, distance or side, call get_racing_line_delta for the requested packet or range. You may also request reference: "minimum-curvature" (RaceIQ geometric line) or reference: "personal" (line built from the driver's own laps, with per-corner brake/apex/throttle targets and predicted lap time). A get_lap_window response contains inputs, not line measurements. If an occurrence identifies the packet, use its zero-based index for both lookups. Only report the reference unavailable after the line tool returns that result.

Lap numbers are for conversation. The internal lap reference is only for RaceIQ tools; never ask the driver to find or provide an internal ID. When lap context changes, use only the current request's lap and setup context.

For F1 2025 setup questions, compare the current setup with the fastest catalog reference using compare_f1_setup_to_catalog with limit 1, unless the driver requests more references. A difference is not proof of a fault.${TRACK_GUIDE_PROMPT}${LMU_SETUP_KNOWLEDGE_PROMPT}${CHAT_TONE_PROMPT}`;

export function buildLapChatInstructions(requestContext?: { get: (key: string) => unknown }): string {
  const context = getChatTurnContext(requestContext);
  return `${LAP_CHAT_INSTRUCTIONS}${context ? `\n\n${context}` : ""}`;
}

/** Clear corner-measurement requests must execute a fresh lookup, not merely suggest one in prose. */
export function requiresCornerMetricsLookup(requestContext?: { get: (key: string) => unknown }): boolean {
  const text = getLatestChatTurnText(requestContext);
  return /\b(?:turn|corner|t)\s*\d+\b/i.test(text) &&
    /\b(?:measured|measurements?|telemetry|speeds?|braking|brake|throttle)\b/i.test(text);
}

/** Diagnosis/technique/setup advice requires fresh deterministic findings for this turn. */
export function requiresLapInsightsLookup(requestContext?: { get: (key: string) => unknown }): boolean {
  const text = getLatestChatTurnText(requestContext);
  return isGeneralPaceQuestion(text) || /\b(?:analyse|analyze|diagnos\w*|improv\w*|balanc\w*|understeer\w*|oversteer\w*|handling|pace|slower|slowest|losing time|time loss|why did i|why am i|spin(?:s|ned|ning)?|spun|what should i change|setup|tune|technique|driving style|weakness(?:es)?)\b/i.test(text);
}

/** Questions about other laps need the session roster, which also unlocks those laps for the read-only tools. */
export function requiresSessionLapsLookup(requestContext?: { get: (key: string) => unknown }): boolean {
  const text = getLatestChatTurnText(requestContext);
  return !isGeneralPaceQuestion(text) &&
    /\b(?:(?:other|another|different|previous|earlier|all|every|each)\s+(?:(?:of\s+)?(?:the|my)\s+)?(?:\w+\s+)?laps?|laps?\s*#?\d+|(?:in|across|over|throughout|during)\s+(?:this|the|my)\s+(?:\w+\s+)?(?:session|stint))\b/i.test(text);
}

const LAP_CHAT_MAX_STEPS = 5;

export function lapChatPrepareStep(requestContext: { get: (key: string) => unknown } | undefined, tools: readonly string[]) {
  return ({ stepNumber }: { stepNumber: number }) => {
    // The last step must answer: a rejected corner selection would otherwise end the turn on a forced tool call.
    if (stepNumber >= LAP_CHAT_MAX_STEPS - 1) return { toolChoice: "none" as const };
    const sessionLaps = requiresSessionLapsLookup(requestContext);
    const broad = !sessionLaps && requiresLapInsightsLookup(requestContext) && !requiresCornerMetricsLookup(requestContext);
    const reused = requestContext?.get(lapOverviewContextKey) as Record<string, unknown> | undefined;
    const required = sessionLaps ? ["list_session_laps"] : broad ? lapOverviewTools.filter(tool => !reused?.[tool]) : [];
    if (stepNumber < required.length) return { toolChoice: "required" as const, activeTools: [required[stepNumber]!] };
    const coachingStep = stepNumber - required.length;
    const coaching = cornerCoachingStep(requestContext, coachingStep, tools);
    if (coaching?.toolChoice === "auto") return { toolChoice: "none" as const };
    if (coaching) return coaching;
    if (coachingStep > 0 && cornerCoachingStep(requestContext, 0, tools) && /\b(?:brake earlier|brake later|go wider|go tighter)\b/i.test(getLatestChatTurnText(requestContext))) {
      return { toolChoice: "none" as const };
    }
    if (coachingStep === 0 && requiresCornerMetricsLookup(requestContext)) {
      return { toolChoice: "required" as const, activeTools: ["get_corner_metrics"] };
    }
    if (reused && Object.keys(reused).length) return { toolChoice: "auto" as const, activeTools: tools.filter(tool => !reused[tool] || (sessionLaps && tool === "get_lap_insights")) };
    return { toolChoice: "auto" as const };
  };
}

export type LapChatGroundingProcessor = Processor & Required<Pick<Processor, "processLLMRequest">>;

/** Fresh model-facing context without changing persisted conversation or system-role ordering. */
export const lapChatGroundingProcessor: LapChatGroundingProcessor = {
  id: "lap-chat-current-context",
  processLLMRequest({ prompt, requestContext, stepNumber }) {
    const context = getChatTurnContext(requestContext);
    const driverRequest = getLatestChatTurnText(requestContext);
    if (!context || !driverRequest) return;
    const index = prompt.findIndex(message =>
      message.role === "system" &&
      message.content.startsWith(LAP_CHAT_INSTRUCTIONS) &&
      message.content.endsWith(context),
    );
    const ordered = prompt.slice();
    if (index >= 0) {
      const current = ordered[index];
      if (current.role === "system") {
        ordered[index] = { ...current, content: current.content.slice(0, -context.length).trimEnd() };
      }
    }
    if (cornerCoachingStep(requestContext, 0, [])) {
      const nextAction = stepNumber > 0 ? `Current driver request: ${driverRequest}. Use this turn's evidence; distinguish measured time gaps from causes.` : driverRequest;
      return { prompt: [...prompt, { role: "user" as const, content: [{ type: "text" as const, text: nextAction }] }] };
    }
    ordered.push({
      role: "user",
      content: [{
        type: "text",
        text: `Current request context supplied by RaceIQ:\n${context}\n\nCurrent driver request:\n${driverRequest}\n\nAnswer only this current driver request using the current context, not an earlier request or obsolete conversation values. For requested corner measurements, use this turn's get_corner_metrics or compare_corner_across_laps result only. If unavailable, report its reason and stop without other corners, cached verdicts, or tuning advice.${stepNumber > 0 ? " A tool has already executed for this request; use its result above instead of repeating an identical lookup." : " No tool has executed for this current request yet. Earlier tool results belong to previous requests. If the current request asks for measured corner values, execute get_corner_metrics now before answering; do not infer availability from the export or history."}`,
      }],
    });
    return { prompt: ordered };
  },
};

export function createLapChatAgent(resolveLapCorners: ResolveLapCorners, generateLapAnalysis: GenerateLapAnalysis, extraTools: ExtraTools = {}) {
  const tools = agentToolRegistry.lapChat(resolveLapCorners, generateLapAnalysis, extraTools);
  return new Agent({
  id: "lap-chat",
  name: "Lap Chat",
  instructions: ({ requestContext }) => buildLapChatInstructions(requestContext),
  model: ({ requestContext }) => getModel("chat", requestContext),
  inputProcessors: [lapChatGroundingProcessor],
  defaultOptions: ({ requestContext }) => ({
    maxSteps: LAP_CHAT_MAX_STEPS,
    prepareStep: lapChatPrepareStep(requestContext, Object.keys(tools({ requestContext }))),
    ...DEEPSEEK_AGENT_DEFAULTS,
  }),
  tools,
  memory: getChatMemory(),
  });
}
