"use client";

import { ThreadPrimitive } from "@assistant-ui/react";
import { ArrowUpIcon } from "lucide-react";
import { type FC, useContext } from "react";
import type { ChatKind } from "../../contracts";
import { m } from "@raceiq/client-platform/messages";
import { InputDisabledContext } from "./thread-context";

const CONTENT = {
  lap: { title: "ai_chat_empty_lap_title", prompts: ["ai_chat_empty_lap_1", "ai_chat_empty_lap_2", "ai_chat_empty_lap_3", "ai_chat_empty_lap_4", "ai_chat_empty_lap_5", "ai_chat_empty_lap_6"] },
  compare: { title: "ai_chat_empty_compare_title", prompts: ["ai_chat_empty_compare_1", "ai_chat_empty_compare_2", "ai_chat_empty_compare_3", "ai_chat_empty_compare_4", "ai_chat_empty_compare_5", "ai_chat_empty_compare_6"] },
  experiment: { title: "ai_chat_empty_experiment_title", prompts: ["ai_chat_empty_experiment_1", "ai_chat_empty_experiment_2", "ai_chat_empty_experiment_3", "ai_chat_empty_experiment_4", "ai_chat_empty_experiment_5", "ai_chat_empty_experiment_6"] },
  "race-plan": { title: "ai_chat_empty_plan_title", prompts: ["ai_chat_empty_plan_1", "ai_chat_empty_plan_2", "ai_chat_empty_plan_3", "ai_chat_empty_plan_4", "ai_chat_empty_plan_5", "ai_chat_empty_plan_6"] },
} as const satisfies Record<ChatKind, { title: keyof typeof m; prompts: (keyof typeof m)[] }>;

export const EmptyChat: FC<{ kind: ChatKind }> = ({ kind }) => {
  const disabled = useContext(InputDisabledContext);
  const { title, prompts } = CONTENT[kind];
  return (
    <div className="aui-empty-chat my-auto flex flex-col gap-3 pb-4">
      <h2 className="text-[1.3125rem] leading-tight font-semibold tracking-tight text-balance text-app-text">{m[title]()}</h2>
      <ul className="flex flex-col gap-1.5">
        {prompts.map((key) => (
          <li key={key}>
            <ThreadPrimitive.Suggestion
              prompt={m[key]()}
              send
              disabled={disabled}
              className="group flex w-full items-center justify-between min-h-[42px] gap-3 rounded-[14px] bg-app-card-raised px-3.5 py-2 text-start text-app-subtext text-app-text transition-colors hover:bg-app-selected focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {m[key]()}
              <ArrowUpIcon aria-hidden="true" className="size-[15px] shrink-0 text-app-text-muted transition-colors group-hover:text-app-text" />
            </ThreadPrimitive.Suggestion>
          </li>
        ))}
      </ul>
    </div>
  );
};
