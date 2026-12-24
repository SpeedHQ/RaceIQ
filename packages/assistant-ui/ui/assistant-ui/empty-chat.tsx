"use client";

import { ThreadPrimitive } from "@assistant-ui/react";
import { ArrowUpIcon } from "lucide-react";
import { type FC, useContext } from "react";
import type { AssistantUiMessages, ChatKind } from "../../contracts";
import { useAssistantUiHost } from "../host";
import { InputDisabledContext } from "./thread-context";

const CONTENT = {
  lap: { title: "ai_chat_empty_lap_title", prompts: ["ai_chat_empty_lap_1", "ai_chat_empty_lap_2", "ai_chat_empty_lap_3", "ai_chat_empty_lap_4", "ai_chat_empty_lap_5", "ai_chat_empty_lap_6"] },
  compare: { title: "ai_chat_empty_compare_title", prompts: ["ai_chat_empty_compare_1", "ai_chat_empty_compare_2", "ai_chat_empty_compare_3", "ai_chat_empty_compare_4", "ai_chat_empty_compare_5", "ai_chat_empty_compare_6"] },
  experiment: { title: "ai_chat_empty_experiment_title", prompts: ["ai_chat_empty_experiment_1", "ai_chat_empty_experiment_2", "ai_chat_empty_experiment_3", "ai_chat_empty_experiment_4", "ai_chat_empty_experiment_5", "ai_chat_empty_experiment_6"] },
  "race-plan": { title: "ai_chat_empty_plan_title", prompts: ["ai_chat_empty_plan_1", "ai_chat_empty_plan_2", "ai_chat_empty_plan_3", "ai_chat_empty_plan_4", "ai_chat_empty_plan_5", "ai_chat_empty_plan_6"] },
} as const satisfies Record<ChatKind, { title: keyof AssistantUiMessages; prompts: (keyof AssistantUiMessages)[] }>;

// Drawn in driving order, slowest where the car is: brake late, clip the apex, then full throttle out.
const RACING_LINE = [
  { d: "M-10 110H130", className: "stroke-status-success motion-safe:animate-[drawLine_300ms_linear_both]" },
  { d: "M130 110H190C214 110 232 100 243 84", className: "stroke-status-danger motion-safe:animate-[drawLine_350ms_ease-out_300ms_both]" },
  { d: "M243 84C256 69 256 49 243 34", className: "stroke-status-warning motion-safe:animate-[drawLine_350ms_linear_650ms_both]" },
  { d: "M243 34C232 18 214 8 190 8H-10", className: "stroke-status-success motion-safe:animate-[drawLine_600ms_ease-in_1000ms_both]" },
];

const Hairpin: FC = () => (
  <svg viewBox="0 0 320 118" fill="none" aria-hidden="true" className="aui-empty-chat-hairpin h-auto! w-full! max-w-sm mask-l-from-60% [@media(max-height:640px)]:hidden">
    <path d="M-10 98H230A39 39 0 0 0 230 20H-10" strokeWidth="38" className="stroke-app-border-input" />
    <path d="M-10 98H230A39 39 0 0 0 230 20H-10" strokeWidth="36" className="stroke-app-surface-alt" />
    <path d="M230 78A19 19 0 0 0 230 40" strokeWidth="4" className="stroke-app-text" />
    <path d="M230 78A19 19 0 0 0 230 40" strokeWidth="4" strokeDasharray="6 6" className="stroke-status-danger" />
    {RACING_LINE.map(({ d, className }) => (
      <path key={d} d={d} pathLength={1} strokeWidth="3" className={`${className} [stroke-dasharray:1] motion-safe:[stroke-dashoffset:1]`} />
    ))}
  </svg>
);

export const EmptyChat: FC<{ kind: ChatKind }> = ({ kind }) => {
  const { m } = useAssistantUiHost();
  const disabled = useContext(InputDisabledContext);
  const { title, prompts } = CONTENT[kind];
  return (
    <div className="aui-empty-chat my-auto flex flex-col gap-5 pb-6">
      <Hairpin />
      <h2 className="text-app-title @md:text-2xl font-semibold tracking-tight text-balance text-app-text">{m[title]()}</h2>
      <ul className="flex flex-col divide-y divide-app-border border-y border-app-border">
        {prompts.map((key) => (
          <li key={key}>
            <ThreadPrimitive.Suggestion
              prompt={m[key]()}
              send
              disabled={disabled}
              className="group flex w-full items-center justify-between gap-3 py-3 text-start text-app-subtext text-app-text-secondary transition-colors hover:text-app-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:opacity-50 pointer-coarse:min-h-11"
            >
              {m[key]()}
              <ArrowUpIcon aria-hidden="true" className="shrink-0 text-app-text-dim transition-colors group-hover:text-app-accent group-focus-visible:text-app-accent" />
            </ThreadPrimitive.Suggestion>
          </li>
        ))}
      </ul>
    </div>
  );
};
