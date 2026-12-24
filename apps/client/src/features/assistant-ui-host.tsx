import type { ReactNode } from "react";
import { useRouterState } from "@tanstack/react-router";
import { StreamingSpeechPlayer, useLiveEngineerStore } from "@raceiq/live-engineer/ui";
import type { VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import { AssistantUiProvider } from "@raceiq/assistant-ui/ui";
import type { AssistantUiHost } from "@raceiq/assistant-ui/contracts";
import { AiModelPicker, modelsOrFallback, reasoningLevelLabels, useAiModelData } from "@raceiq/settings/ui";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { PanelSectionHeader } from "@/components/ui/panel-section-header";
import { Table, TableCell, TableHead, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useSaveSettings, useSettings } from "@/hooks/settings";
import { buildWebSocketUrl, type DevWebSocketTarget } from "@/hooks/websocket-url";
import { localizeChatGptRecovery } from "@/lib/chatgpt-recovery";
import { isAiAnalysisConfigured, isAiChatConfigured, launchAiFeature } from "@/lib/is-ai-configured";
import { formatBytes } from "@/lib/format-bytes";
import { downloadResponse } from "@/lib/lap-export";
import { authenticatedFetch, client } from "@/lib/rpc";
import { m } from "@/paraglide/messages";
import { getLocale } from "@/paraglide/runtime";
import { uiStore } from "@/stores/ui";
import voiceWorkletUrl from "./voice-capture.worklet.js?url&no-inline";

declare const __RACEIQ_DEV_WS_TARGET__: DevWebSocketTarget;

async function voiceModel(response: { ok: boolean; status: number; json(): Promise<unknown> }): Promise<VoiceChatModelStatus> {
  if (!response.ok) throw new Error(`Speech model request failed (${response.status})`);
  return await response.json() as VoiceChatModelStatus;
}

const voice: AssistantUiHost["voice"] = {
  modelStatus: async () => voiceModel(await client.api["voice-chat"].models.$get()),
  installModel: async () => voiceModel(await client.api["voice-chat"].models.install.$post()),
  listenUrl: () => buildWebSocketUrl(window.location, import.meta.env.DEV ? __RACEIQ_DEV_WS_TARGET__ : undefined).replace(/\/ws$/, "/api/voice-chat/listen"),
  synthesize: (text, signal) => client.api["live-engineer"].tts.stream.$post({ json: { text } }, { init: { signal } }),
  workletUrl: voiceWorkletUrl,
  createPlayer: () => new StreamingSpeechPlayer(),
  useCalloutActive: () => useLiveEngineerStore((state) => state.playback === "playing" || state.testLinePlaying || !!state.voiceCurrent?.chained),
  useRouteKey: () => useRouterState({ select: (state) => state.location.pathname }),
};

const assistantUiHost: AssistantUiHost = {
  m, getLocale,
  Button, Badge, Avatar, AvatarFallback, AvatarImage, Collapsible, CollapsibleContent, CollapsibleTrigger,
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DropdownMenu, PanelSectionHeader,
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
