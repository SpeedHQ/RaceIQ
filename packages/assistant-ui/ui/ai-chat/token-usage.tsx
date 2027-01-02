"use client";

import { useAuiState } from "@assistant-ui/react";
import { useThreadTokenUsage } from "@assistant-ui/react-ai-sdk";
import { contextWindowFor } from "@raceiq/shared/integrations/ai/context-window"
import { estimateChatGptApiCost, type ChatGptRequestUsage } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import { selectionApplies, type LocalModelReasoning, type LocalReasoningSelection } from "@raceiq/shared/integrations/ai/local-reasoning";
import { chatGptReasoningLevels, openAiReasoningEffort } from "@raceiq/shared/integrations/ai/openai-reasoning";
import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext } from "react";


import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { m } from "@raceiq/client-platform/messages";
import { type ChatModelFeature, chatModelInUse } from "@raceiq/client-platform/settings/is-ai-configured";
import { getLocale } from "@raceiq/client-platform/runtime";
import { Button } from "@raceiq/client-ui/button";
import { localReasoningLabels, reasoningLevelLabels } from "@raceiq/settings/ui";
import { fetchAiChatPricing } from "../rpc";
import type { ChatGeneration } from "./chat-history";
import { formatTokens, meterLevel } from "./token-usage-format";
import { VoiceFooterMode } from "./voice/voice-bar";
import { useVoiceControls } from "./voice/voice-context";

/** Which chat the footer is in, and so which model it describes. */
export const ChatModelFeatureContext = createContext<ChatModelFeature>("chat");

const RATE_PER_MTOK: Record<string, { in: number; out: number }> = {
  gemini: { in: 0.1, out: 0.4 },
  openai: { in: 0.15, out: 0.6 },
  "openai-compatible": { in: 0, out: 0 },
};

type LocalModel = { id: string; contextLength?: number; reasoning?: LocalModelReasoning | null };

function localReasoningEffort(
  selection: LocalReasoningSelection | null | undefined,
  endpoint: string | undefined,
  model: string,
  models: LocalModel[] | undefined,
): string | null {
  if (selectionApplies(selection, endpoint, model)) return localReasoningLabels[selection.option]();
  return models?.find(({ id }) => id === model)?.reasoning ? m.ai_chat_model_default_effort() : null;
}

export function TokenUsageFooter({
  generations,
  viewingGen,
  activeGen,
  onViewGen,
  start,
}: {
  generations: ChatGeneration[];
  viewingGen: number;
  activeGen: number;
  onViewGen: (gen: number) => void;
  start?: ReactNode;
}) {
  const voice = useVoiceControls();
  const usage = useThreadTokenUsage();
  const { displaySettings } = useSettings();
  const isRunning = useAuiState((s) => s.thread.isRunning);
  const subscriptionUsage = useAuiState((s) => {
    const lastAssistant = s.thread.messages.findLast((message) => message.role === "assistant");
    return lastAssistant?.metadata.custom.subscriptionUsage as ChatGptRequestUsage[] | undefined;
  });
  const { data: pricing } = useQuery({
    queryKey: ["ai-chat-pricing"],
    queryFn: fetchAiChatPricing,
    enabled: Boolean(subscriptionUsage?.length),
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const subscriptionCost = subscriptionUsage && pricing ? estimateChatGptApiCost(subscriptionUsage, pricing) : null;
  const { provider, model } = chatModelInUse(displaySettings, useContext(ChatModelFeatureContext));
  const subscriptionEffort = displaySettings.chatSubscriptionReasoningLevel;
  const cloudEffort = provider === "openai"
    ? reasoningLevelLabels[openAiReasoningEffort(provider, displaySettings.chatReasoningLevel)]
    : provider === "chatgpt-subscription" && model
      ? subscriptionEffort && chatGptReasoningLevels(model).includes(subscriptionEffort)
        ? reasoningLevelLabels[subscriptionEffort] : m.ai_chat_model_default_effort()
      : null;
  const { data: openAiCompatibleModels } = useQuery({
    queryKey: ["ai-models", "openai-compatible-context"],
    queryFn: async () => {
      const res = await fetch("/api/ai-models?providers=openai-compatible");
      if (!res.ok) throw new Error(`ai-models failed (${res.status})`);
      const body = (await res.json()) as { "openai-compatible"?: LocalModel[] };
      return body["openai-compatible"] ?? [];
    },
    enabled: provider === "openai-compatible",
    staleTime: 60_000,
  });
  const effort = provider === "openai-compatible"
    ? localReasoningEffort(displaySettings.chatLocalReasoning, displaySettings.localEndpoint, model, openAiCompatibleModels)
    : cloudEffort;
  const openAiCompatibleContext =
    provider === "openai-compatible"
      ? (openAiCompatibleModels?.find((m) => m.id === model) ?? (openAiCompatibleModels?.length === 1 ? openAiCompatibleModels[0] : undefined))?.contextLength
      : undefined;
  const limit = contextWindowFor(provider, model, openAiCompatibleContext);
  const estimatedTokens = useAuiState((s) => {
    let chars = s.composer.text.length;
    for (const m of s.thread.messages) {
      for (const part of m.content) {
        if (part.type === "text" || part.type === "reasoning") chars += part.text.length;
      }
    }
    return Math.ceil(chars / 4);
  });
  const used = usage?.inputTokens || estimatedTokens;
  const level = meterLevel(used, limit ?? 0);
  const barColor = level === "danger" ? "bg-status-danger" : level === "warn" ? "bg-status-warning" : "bg-app-border";
  const pct = limit != null && limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  const rate = RATE_PER_MTOK[provider] ?? { in: 0, out: 0 };
  const cost = ((usage?.inputTokens ?? 0) * rate.in + (usage?.outputTokens ?? 0) * rate.out) / 1_000_000;

  const maxGen = generations.length ? generations[generations.length - 1].generation : activeGen;
  const hasUsage = (usage?.totalTokens ?? 0) > 0;
  return (
    <div className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-0.5 px-8 pt-2 text-app-label text-app-text-muted tabular-nums">
      {start}
      {voice?.session.active ? <VoiceFooterMode voice={voice} /> : effort && <span>{m.ai_reasoning_enabled()}: {effort}</span>}
      <span className="flex items-center gap-1" title={level === "ok" ? undefined : m.ai_chat_context_filling()}>
        <span>
          {formatTokens(used)} / {limit != null ? formatTokens(limit) : "?"}
        </span>
        {limit != null && (
          <span className="inline-block h-1 w-10 rounded-full bg-app-border/30 overflow-hidden">
            <span className={`block h-full ${barColor}`} style={{ width: `${pct}%` }} />
          </span>
        )}
      </span>
      {hasUsage && <span>{usage!.totalTokens} {m.ai_chat_tokens_short()}</span>}
      {hasUsage && usage!.inputTokens != null && <span>{m.ai_chat_input_short()} {usage!.inputTokens}</span>}
      {hasUsage && usage!.outputTokens != null && <span>{m.ai_chat_output_short()} {usage!.outputTokens}</span>}
      {hasUsage && (usage!.reasoningTokens ?? 0) > 0 && <span>{m.ai_chat_reasoning_short()} {usage!.reasoningTokens}</span>}
      {hasUsage && (usage!.cachedInputTokens ?? 0) > 0 && <span>{m.ai_chat_cached_short()} {usage!.cachedInputTokens}</span>}
      {!isRunning && subscriptionCost != null && subscriptionCost > 0 && pricing?.fetchedAt != null && (
        <span title={m.ai_chat_api_rates_fetched({ date: new Intl.DateTimeFormat(getLocale(), { dateStyle: "medium" }).format(pricing.fetchedAt) })}>
          {m.ai_chat_estimated_api_cost({ amount: new Intl.NumberFormat(getLocale(), {
            style: "currency", currency: "USD", maximumFractionDigits: 8,
          }).format(subscriptionCost) })}
        </span>
      )}
      {!subscriptionUsage && hasUsage && cost > 0 && <span>≈ ${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(3)}</span>}
      {maxGen > 1 && (
        <span className="flex items-center gap-0.5">
          <Button
            type="button"
            onClick={() => onViewGen(Math.max(1, viewingGen - 1))}
            disabled={viewingGen <= 1}
            className="px-1 border-0 bg-transparent text-app-text-muted hover:bg-app-selected hover:text-app-text disabled:opacity-30"
            title={m.ai_chat_previous_generation()}
          >
            ‹
          </Button>
          <span>
            {m.chat_generation({ current: viewingGen, total: maxGen })}
          </span>
          <Button
            type="button"
            onClick={() => onViewGen(Math.min(maxGen, viewingGen + 1))}
            disabled={viewingGen >= maxGen}
            className="px-1 border-0 bg-transparent text-app-text-muted hover:bg-app-selected hover:text-app-text disabled:opacity-30"
            title={m.ai_chat_next_generation()}
          >
            ›
          </Button>
        </span>
      )}
    </div>
  );
}
