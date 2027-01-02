import type { m } from "@raceiq/client-platform/messages";
import type { ChatKind } from "../../contracts";

export const EMPTY_CHAT_CONTENT = {
  lap: { title: "ai_chat_empty_lap_title", prompts: ["ai_chat_empty_lap_1", "ai_chat_empty_lap_2", "ai_chat_empty_lap_3", "ai_chat_empty_lap_4", "ai_chat_empty_lap_5", "ai_chat_empty_lap_6"] },
  compare: { title: "ai_chat_empty_compare_title", prompts: ["ai_chat_empty_compare_1", "ai_chat_empty_compare_2", "ai_chat_empty_compare_3", "ai_chat_empty_compare_4", "ai_chat_empty_compare_5", "ai_chat_empty_compare_6"] },
  experiment: { title: "ai_chat_empty_experiment_title", prompts: ["ai_chat_empty_experiment_1", "ai_chat_empty_experiment_2", "ai_chat_empty_experiment_3", "ai_chat_empty_experiment_4", "ai_chat_empty_experiment_5", "ai_chat_empty_experiment_6"] },
  "race-plan": { title: "ai_chat_empty_plan_title", prompts: ["ai_chat_empty_plan_1", "ai_chat_empty_plan_2", "ai_chat_empty_plan_3", "ai_chat_empty_plan_4", "ai_chat_empty_plan_5", "ai_chat_empty_plan_6"] },
  paint: { title: "paint_shop_chat_title", prompts: ["paint_shop_chat_prompt_1", "paint_shop_chat_prompt_2", "paint_shop_chat_prompt_3", "paint_shop_chat_prompt_4", "paint_shop_chat_prompt_5", "paint_shop_chat_prompt_6"] },
} as const satisfies Record<ChatKind, { title: keyof typeof m; prompts: (keyof typeof m)[] }>;
