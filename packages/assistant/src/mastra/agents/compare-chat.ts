/**
 * Compare Chat — free-form conversational comparison persona.
 *
 * Used by the compare-flow chat (POST /api/laps/:a/compare/:b/chat).
 * Same persona as compare-engineer but with persistent Mastra memory so the
 * driver can ask follow-up questions across a session.
 */
import { agentToolRegistry, type ExtraTools } from "../tools/agent-tool-registry";
import { Agent } from "@mastra/core/agent";
import { compareEngineerPersona } from "@raceiq/assistant/ai/compare-engineer";
import { getChatTurnContext } from "@raceiq/assistant/ai/chat-message-context";
import { getChatMemory } from "@raceiq/assistant/ai/chat-agent";
import { getModel } from "@raceiq/assistant/ai/model-provider";
import { loadSettings } from "@raceiq/runtime-config/settings";
import type { ResolveLapCorners } from "@raceiq/assistant/mastra/tools/corner-metrics";
import type { GenerateLapAnalysis } from "@raceiq/assistant/mastra/tools/lap-analysis";
import { CHAT_TONE_PROMPT, CORNER_COACHING_FORMAT, DELTA_TABLE_PROMPT, TRACK_GUIDE_PROMPT } from "@raceiq/shared/integrations/ai/prompt-snippets";
import { DEEPSEEK_AGENT_DEFAULTS } from "@raceiq/assistant/mastra/model";
export function createCompareChatAgent(resolveLapCorners: ResolveLapCorners, generateLapAnalysis: GenerateLapAnalysis, extraTools: ExtraTools = {}) {
  return new Agent({
    defaultOptions: DEEPSEEK_AGENT_DEFAULTS,
  id: "compare-chat",
  name: "Compare Chat",
  instructions: ({ requestContext }) => {
    const s = loadSettings();
    const context = getChatTurnContext(requestContext);
    return (
      compareEngineerPersona(s.unit, s.temperatureUnit, s.language) +
      TRACK_GUIDE_PROMPT +
      CORNER_COACHING_FORMAT +
      DELTA_TABLE_PROMPT +
      "\nThe server provides lap IDs and authoritative per-segment timing deltas in context. Use those values; never ask the driver for IDs or recalculate timing deltas." +
      "\nLap A is the driver's lap and Lap B is the target. Coach Lap A only, and only where it loses time to Lap B." +
      "\nUse only the two selected laps, even for fastest-corner questions. If neither provides a usable reference, say so. Do not use other laps from history or claim a session best." +
      "\nAnswer from measured telemetry without requiring a report. Only generate a report when the driver explicitly requests one." +
      CHAT_TONE_PROMPT +
      (context ? `\n\n${context}` : "")
    );
  },
  model: ({ requestContext }) => getModel("chat", requestContext),
  tools: agentToolRegistry.compareChat(resolveLapCorners, generateLapAnalysis, extraTools),
  memory: getChatMemory(),
  });
}
