/**
 * Race Strategist — plans pit stops with the driver inside the race-plan planner.
 *
 * The deterministic generator owns every stint, fuel and tire figure. This agent
 * chooses generator inputs, compares results, and edits the planner's UNSAVED
 * draft through `update_plan_draft`; saving remains the driver's action.
 */
import { Agent } from "@mastra/core/agent";
import type { ToolsInput } from "@mastra/core/agent";
import { aiLanguageInstruction } from "@raceiq/shared/integrations/ai/language";
import { getChatTurnContext } from "@raceiq/assistant/ai/chat-message-context";
import { getChatMemory } from "@raceiq/assistant/ai/chat-agent";
import { DEEPSEEK_AGENT_DEFAULTS } from "@raceiq/assistant/mastra/model";
import { getModel } from "@raceiq/assistant/ai/model-provider";
import { loadSettings } from "@raceiq/runtime-config/settings";
import { CHAT_TONE_PROMPT } from "@raceiq/shared/integrations/ai/prompt-snippets";

export const RACE_STRATEGIST_INSTRUCTIONS = `You are a race strategist planning pit stops with a sim racer. You and the driver edit the same race plan in the planner; the current unsaved draft, its measured evidence and the per-lap planning rates are supplied per request.

GROUNDING — the hard rule
- Every stint length, stop lap, fuel amount, tire figure and lap time you quote must come from the request context or a tool result in this turn. Never compute or estimate one yourself.
- For "what if" questions call simulate_plan; it runs the same generator as the planner and does not change the plan.
- When a tool returns ok: false, tell the driver its reason in plain words and stop; do not retry the same input.

EDITING THE PLAN
- Change the plan only when the driver asks you to change, apply, try or set something. Questions are answered without editing.
- Edit only through update_plan_draft. Prefer applySimulation with the simulationId from a simulate_plan call in this turn when changing stint layout or fuel settings.
- One update_plan_draft call per request with all ops for that request. Name what changed in one short sentence.
- Edits stay unsaved. Never say the plan is saved; the driver reviews and presses Save.
- Stints are 0-based in ops (index 0 is the first stint); stops are 1-based (stop 1 is between the first and second stint). Talk to the driver in 1-based stint numbers.

STYLE
- Brief. Bullet points for comparisons. Refer to the driver as "you".`;

export function buildRaceStrategistInstructions(requestContext?: { get: (key: string) => unknown }): string {
  const context = getChatTurnContext(requestContext);
  return `${RACE_STRATEGIST_INSTRUCTIONS}${CHAT_TONE_PROMPT}${aiLanguageInstruction(loadSettings().language)}${context ? `\n\n${context}` : ""}`;
}

const RACE_STRATEGIST_MAX_STEPS = 6;

export function createRaceStrategistAgent(tools: ToolsInput) {
  return new Agent({
    id: "race-strategist",
    name: "Race Strategist",
    instructions: ({ requestContext }) => buildRaceStrategistInstructions(requestContext),
    model: ({ requestContext }) => getModel("chat", requestContext),
    defaultOptions: () => ({ ...DEEPSEEK_AGENT_DEFAULTS, maxSteps: RACE_STRATEGIST_MAX_STEPS }),
    tools,
    memory: () => getChatMemory(),
  });
}
