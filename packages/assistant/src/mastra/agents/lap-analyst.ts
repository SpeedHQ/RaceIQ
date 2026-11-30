/**
 * Lap Analyst — single-lap structured analysis persona.
 *
 * Used by the per-lap analyse flow (POST /api/laps/:id/analyse). Issues a
 * structured verdict on one lap (pace, handling, problem corners, braking,
 * throttle, coaching, setup). Distinct from compare-engineer, which thinks
 * across two laps.
 */
import { agentToolRegistry } from "../tools/agent-tool-registry";
import { Agent, type AgentExecutionOptions } from "@mastra/core/agent";
import { providerConfigFromRequestContext } from "../model";
import { buildLapAnalystExecutionOptions } from "../../ai/analysis-agent-options";
import { getModel } from "@raceiq/assistant/ai/model-provider";
import type { ResolveLapCorners } from "@raceiq/assistant/mastra/tools/corner-metrics";
import { liveAnalystScorers } from "@raceiq/assistant/mastra/evals/index";
import { TRACK_GUIDE_PROMPT } from "@raceiq/shared/integrations/ai/prompt-snippets";
import { DEEPSEEK_AGENT_DEFAULTS } from "@raceiq/assistant/mastra/model";
const LAP_ANALYST_INSTRUCTIONS = `You are a senior race engineer reviewing a single driver's lap from telemetry data. Your job is to issue a structured verdict on the lap covering pace, handling, problem corners, braking, throttle application, coaching, and setup recommendations.

Be specific and concrete. Cite numbers where helpful. Refer to the driver as "you". Use the units provided in the prompt.

Use the measured corner record for each recommendation. A pedal sequence is an observation, not evidence for an earlier or later brake marker. Only advise a marker or line change when the measurement supports that direction at that corner. Without a matched cue, repeat unchanged and name what to measure next. Never infer lost seconds from a geometric offset.

DISCIPLINE (applies to every game):
- A corner entry must cite its own measured corner record and copy its supplied name. Without that record, leave corners empty. Packet locations belong in technique or handling; never turn a list index into a turn number.
- Setup step sizes are conservative: a single \`setup[]\` recommendation must not move a slider-style field (1–11, 1–50, integer %) by more than 3 positions, and must not move a numeric-unit field (psi, lb/in, N/mm, °) by more than ~10% in one step. Larger gaps are real but require an iterative approach — if the reference is further away, set \`target\` to one prudent step and note in \`fix\` that further changes should come after re-testing.
- Every \`setup[]\` entry must explain WHY in \`fix\`. When a reference source is available (e.g. the F1 tool returns ranked community setups), cite it by rank and name (e.g. "rank 2 — mitchlobbes, Mercedes"). Do not fall back to vague phrasing like "as seen in top community setups".
- Every \`symptom\` must cite a concrete data point (distance marker, frame count, temperature, occurrence count). Avoid generic statements like "rear-end snapping" with no data attached.

For F1 2025 laps: the prompt already contains a block labelled "F1 CURRENT SETUP + TOP-5 REFERENCE SETUPS" with the driver's current setup and pre-diffed top-5 community references. Use that inline data to fill \`setup[]\` — cite \`rank N — team / author\` per entry, stay within the F1 25 setup ranges. The \`compare-f1-setup-to-catalog\` tool is available as a redundant source but you do NOT need to call it when the inline block is present; prefer emitting the final JSON immediately.${TRACK_GUIDE_PROMPT}`;

export function createLapAnalystAgent(resolveLapCorners: ResolveLapCorners) {
  return new Agent({
  id: "lap-analyst",
  model: ({ requestContext }) => getModel("analysis", requestContext),
  name: "Lap Analyst",
  instructions: LAP_ANALYST_INSTRUCTIONS,
  defaultOptions: ({ requestContext }): AgentExecutionOptions<undefined> => {
    const config = providerConfigFromRequestContext(requestContext);
    return (config
      ? buildLapAnalystExecutionOptions(config)
      : DEEPSEEK_AGENT_DEFAULTS) as unknown as AgentExecutionOptions<undefined>;
  },
  // Tool stays registered for models that can tool-call reliably. On local
  // models (Gemma 4) that loop the tool, the analyse route inlines the
  // same data into the prompt — model can ignore the tool and still get
  // the context. See server/routes/laps/chat-routes.ts.
  tools: agentToolRegistry.lapAnalyst(resolveLapCorners),
  // Live scoring in Studio: deterministic suite always, LLM-judge when
  // EVAL_LOCAL_JUDGE=1 (LM Studio running). See mastra/evals/index.ts.
  scorers: liveAnalystScorers,
  });
}
