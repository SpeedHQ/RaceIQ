import type { ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { StreamingSpeechPlayer, useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import { AssistantUiProvider } from "@raceiq/assistant-ui/ui";
import type { AssistantUiHost } from "@raceiq/assistant-ui/contracts";
import { AiModelPicker, modelsOrFallback, reasoningLevelLabels, useAiModelData } from "@raceiq/settings/ui";
import { Avatar, AvatarFallback, AvatarImage } from "@raceiq/client-ui/avatar";
import { Badge } from "@raceiq/client-ui/badge";
import { Button } from "@raceiq/client-ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@raceiq/client-ui/collapsible";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@raceiq/client-ui/dialog";
import { DropdownMenu } from "@raceiq/client-ui/DropdownMenu";
import { Table, TableCell, TableHead, TableRow } from "@raceiq/client-ui/table";
import { Tabs, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@raceiq/client-ui/tooltip";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { localizeChatGptRecovery } from "@raceiq/client-platform/settings/chatgpt-recovery";
import { isAiAnalysisConfigured, isAiChatConfigured, launchAiFeature } from "@raceiq/client-platform/settings/is-ai-configured";
import { formatBytes } from "@/lib/format-bytes";
import { downloadResponse } from "@raceiq/client-platform/media/lap-export";
import { client } from "@/lib/rpc";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { voiceInputHost } from "./voice-input-host";

const voice: AssistantUiHost["voice"] = {
  ...voiceInputHost,
  synthesize: (text, signal) => client.api["live-engineer"].tts.stream.$post({ json: { text } }, { init: { signal } }),
  createPlayer: () => new StreamingSpeechPlayer(),
  useCalloutActive: () => useLiveEngineerStore((state) => state.speaking),
  useRouteKey: () => useRouterState({ select: (state) => state.location.pathname }),
};

const assistantUiHost: AssistantUiHost = {
  m, getLocale,
  Button, Badge, Avatar, AvatarFallback, AvatarImage, Collapsible, CollapsibleContent, CollapsibleTrigger,
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DropdownMenu,
  Table, TableCell, TableHead, TableRow, Tabs, TabsList, TabsTrigger,
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
  AiModelPicker, useAiModelData, modelsOrFallback, reasoningLevelLabels,
  useSettings, useSaveSettings,
  openSettings: uiStore.actions.openSettings,
  isAiAnalysisConfigured, isAiChatConfigured, launchAiFeature, localizeChatGptRecovery, downloadResponse,
  authenticatedFetch,
  voice,
  formatBytes,
  fetchCachedLapAnalysis: (lapId) => client.api.laps[":id"].analyse.$post({ param: { id: String(lapId) }, query: { cacheOnly: "true" } }),
  deleteLapChatMessage: (lapId, messageId) => client.api.laps[":id"].chat.messages[":messageId"].$delete({ param: { id: lapId, messageId } }),
  compactChatThread: (threadId) => client.api.chats[":threadId"].compact.$post({ param: { threadId } }),
  fetchAiChatPricing: async () => {
    const res = await client.api["ai-chat-pricing"].$get();
    if (!res.ok) throw new Error(`AI chat pricing failed (${res.status})`);
    return res.json();
  },
};

export function AssistantUiHostProvider({ children }: { children: ReactNode }) {
  return <AssistantUiProvider host={assistantUiHost}>{children}</AssistantUiProvider>;
}
