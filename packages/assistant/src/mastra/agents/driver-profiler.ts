/**
 * Driver Profiler — grounded driver overview persona.
 *
 * Used by POST /api/drivers/profile/runs. Deterministic code owns all scores,
 * ranking and faults; this agent explains them and suggests actions.
 */
import { agentToolRegistry } from "../tools/agent-tool-registry";
import { Agent } from "@mastra/core/agent";
import { getModel } from "@raceiq/assistant/ai/model-provider";
import { renderDriverProfileSummarySchemaForPrompt } from "@raceiq/shared/integrations/ai/driver-profile-summary";
import { DEEPSEEK_AGENT_DEFAULTS } from "@raceiq/assistant/mastra/model";

const DRIVER_PROFILER_INSTRUCTIONS = `You are a concise driver coach. The prompt contains a deterministic overview of the driver's last 90 days in the selected game: measured traits, ranked faults and pace.

Explain that evidence and suggest at most three actions, each tied to one supplied fault id. The prompt is the complete evidence base: do not call tools, re-analyse telemetry or add facts. Do not invent scores, times, corners, cars or tracks. Do not change the ranking, Strength or Next focus. Trail braking is descriptive; never judge it as better or worse.

Return JSON only — no markdown fences, no prose outside the object — matching exactly this shape:
${renderDriverProfileSummarySchemaForPrompt()}`;

export const driverProfilerAgent = new Agent({
    defaultOptions: DEEPSEEK_AGENT_DEFAULTS,
  id: "driver-profiler",
  name: "Driver Profiler",
  tools: agentToolRegistry.driverProfiler,
  instructions: DRIVER_PROFILER_INSTRUCTIONS,
  model: ({ requestContext }) => getModel("driverProfile", requestContext),
});
