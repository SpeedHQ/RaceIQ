import { fetchAiProviders } from "../rpc";
import { m } from "@raceiq/client-platform/messages";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

type SubscriptionFeature = "analysis" | "chat" | "autoTune" | "driverProfile";

import { normalizeLocalEndpoint, type LocalModelReasoning } from "@raceiq/shared/integrations/ai/local-reasoning";
import type { AiProvider } from "@raceiq/shared/integrations/ai/providers";
export { isAiProvider } from "@raceiq/shared/integrations/ai/providers";

type ProviderId = AiProvider;
type ModelInfo = { id: string; name: string; contextLength?: number; reasoning?: LocalModelReasoning | null };
type ModelsResponse = {
  gemini: ModelInfo[];
  openai: ModelInfo[];
  anthropic?: ModelInfo[];
  deepseek?: ModelInfo[];
  "openai-compatible": ModelInfo[];
  "chatgpt-subscription"?: (ModelInfo & { features: SubscriptionFeature[]; supportsImages: boolean })[];
  /** Server the `openai-compatible` models came from. */
  _localEndpoint?: string;
  _errors?: Partial<Record<ProviderId, string | null>>;
};

export type AiModelData = {
  aiProviders?: { id: string; name: string; ready?: boolean }[];
  aiModels?: ModelsResponse;
  aiModelsFetching: boolean;
  aiModelsError: boolean;
  modelsRefreshing: boolean;
  refreshModels: { mutate: () => void; isPending: boolean; isError: boolean };
};


export function useAiModelData(selectedProviders: ProviderId[], keyStatus: Record<string, boolean>): AiModelData {
  const qc = useQueryClient();
  const selectedProvidersForFetch = selectedProviders.filter((provider) =>
    provider === "openai-compatible" || provider === "openai" || provider === "chatgpt-subscription" || Boolean(keyStatus[provider]));
  const selectedProvidersCsv = selectedProvidersForFetch.join(",");
  const { data: aiProviders } = useQuery({
    queryKey: ["ai-providers"],
    queryFn: fetchAiProviders,
  });
  const {
    data: aiModels,
    isFetching: aiModelsFetching,
    isError: aiModelsError,
  } = useQuery({
    queryKey: ["ai-models", selectedProvidersCsv],
    queryFn: async ({ signal }) => {
      const url = `/api/ai-models?providers=${encodeURIComponent(selectedProvidersCsv)}`;
      const response = await fetch(url, { signal });
      if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
      return response.json() as Promise<ModelsResponse>;
    },
    enabled: selectedProvidersForFetch.length > 0,
    placeholderData: (previousData) => selectedProvidersForFetch.includes("chatgpt-subscription") ? undefined : previousData,
  });
  const refreshModelsMutation = useMutation({
    mutationFn: async () => {
      if (!selectedProvidersCsv) return { gemini: [], openai: [], anthropic: [], "openai-compatible": [], _errors: { gemini: null, openai: null, anthropic: null, "openai-compatible": null } } as ModelsResponse;
      const base = `/api/ai-models?providers=${encodeURIComponent(selectedProvidersCsv)}&refresh=1`;
      const response = await fetch(base);
      console.info(`[AI] GET ${base} -> ${response.status} ${response.statusText}`);
      if (!response.ok) {
        const text = await response.text().catch(() => "");
        console.warn(`[AI] ${base} error body: ${text || "<empty>"}`);
      }
      if (!response.ok) throw new Error(m.ai_refresh_models_failed());
      return response.json() as Promise<ModelsResponse>;
    },
    onSuccess: (data) => {
      // The endpoint can change while a refresh runs; the previous server's list must not replace the new one.
      const settings = qc.getQueryData<{ localEndpoint?: string }>(["settings"]);
      if (settings && data._localEndpoint && data._localEndpoint !== normalizeLocalEndpoint(settings.localEndpoint)) return;
      qc.setQueryData(["ai-models", selectedProvidersCsv], data);
    },
  });
  return {
    aiProviders,
    aiModels,
    aiModelsFetching,
    aiModelsError,
    modelsRefreshing: refreshModelsMutation.isPending,
    refreshModels: {
      mutate: () => refreshModelsMutation.mutate(),
      isPending: refreshModelsMutation.isPending,
      isError: refreshModelsMutation.isError,
    },
  };
}
