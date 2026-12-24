import type { ComponentProps, ComponentType, ReactNode } from "react";
import type { Avatar as BaseAvatar } from "@base-ui/react/avatar";
import type { Button as BaseButton } from "@base-ui/react/button";
import type { Collapsible as BaseCollapsible } from "@base-ui/react/collapsible";
import type { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { AiProvider } from "@raceiq/shared/integrations/ai/providers";
import type { ChatGptPricingSnapshot } from "@raceiq/shared/integrations/ai/chatgpt-subscription";
import type { OpenAiReasoningLevel } from "@raceiq/shared/integrations/ai/openai-reasoning";
import type { VoiceChatMode, VoiceChatModelStatus } from "@raceiq/shared/platform/voice-chat/protocol";
import type { AssistantUiMessages } from "./messages";

/** What a chat is about; decides the empty chat's title and starter questions. */
export type ChatKind = "lap" | "compare" | "experiment" | "race-plan";

export interface AssistantUiSpeechPlayback {
  received: Promise<void>;
  started: Promise<void>;
  ended: Promise<void>;
  cancel(): void;
}

export interface AssistantUiSpeechPlayer {
  unlock(): Promise<void>;
  play(body: ReadableStream<Uint8Array>): AssistantUiSpeechPlayback;
  stop(): void;
  dispose(): void;
}

export interface AssistantUiVoiceHost {
  modelStatus: () => Promise<VoiceChatModelStatus>;
  installModel: () => Promise<VoiceChatModelStatus>;
  listenUrl: () => string;
  synthesize: (text: string, signal: AbortSignal) => Promise<Pick<Response, "status" | "ok" | "json" | "body">>;
  workletUrl: string;
  createPlayer: () => AssistantUiSpeechPlayer;
  useCalloutActive: () => boolean;
  useRouteKey: () => string;
}

export type AssistantUiButtonVariant = "default" | "outline" | "ghost" | "destructive" | "app-outline" | "app-primary" | "app-ghost" | "ai-action" | "close-action" | "destructive-outline" | "analysis-summary" | "link";
export type AssistantUiButtonSize = "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg" | "icon-destructive" | "app-sm" | "app-md";

export interface AssistantUiDisplaySettings {
  aiProvider?: "" | AiProvider;
  aiModel?: string;
  chatProvider?: "" | AiProvider;
  chatModel?: string;
  localEndpoint?: string;
  chatReasoningLevel?: OpenAiReasoningLevel;
  chatSubscriptionReasoningLevel?: OpenAiReasoningLevel | null;
  aiChatVoiceMode?: VoiceChatMode;
  geminiApiKeySet?: boolean;
  openaiApiKeySet?: boolean;
  anthropicApiKeySet?: boolean;
  deepseekApiKeySet?: boolean;
  chatGptSubscriptionConnected?: boolean;
}

export interface AssistantUiModelInfo { id: string; name: string; contextLength?: number }
export type AssistantUiModelsResponse = Partial<Record<Exclude<AiProvider, "chatgpt-subscription">, AssistantUiModelInfo[]>> & {
  "chatgpt-subscription"?: (AssistantUiModelInfo & { features: string[] })[];
};

export interface AssistantUiDropdownMenuActionItem { key: string; type?: "action"; label: string; icon?: ReactNode; disabled?: boolean; title?: string; className?: string; onClick: () => void }
export interface AssistantUiDropdownMenuCheckboxItem { key: string; type: "checkbox"; label: string; icon?: ReactNode; disabled?: boolean; title?: string; className?: string; checked: boolean; onCheckedChange: (checked: boolean) => void }
export type AssistantUiDropdownMenuItem = AssistantUiDropdownMenuActionItem | AssistantUiDropdownMenuCheckboxItem;

export type AssistantUiResponse = Pick<Response, "ok" | "json">;

export interface AssistantUiHost {
  m: AssistantUiMessages;
  getLocale: () => string;

  Button: ComponentType<BaseButton.Props & { variant?: AssistantUiButtonVariant; size?: AssistantUiButtonSize }>;
  Badge: ComponentType<ComponentProps<"span"> & { variant?: "neutral" | "ai-status"; size?: "compact" }>;
  Avatar: ComponentType<BaseAvatar.Root.Props>;
  AvatarImage: ComponentType<BaseAvatar.Image.Props>;
  AvatarFallback: ComponentType<BaseAvatar.Fallback.Props>;
  Collapsible: ComponentType<BaseCollapsible.Root.Props>;
  CollapsibleTrigger: ComponentType<BaseCollapsible.Trigger.Props>;
  CollapsibleContent: ComponentType<BaseCollapsible.Panel.Props>;
  Dialog: ComponentType<BaseDialog.Root.Props>;
  DialogTrigger: ComponentType<BaseDialog.Trigger.Props>;
  DialogContent: ComponentType<BaseDialog.Popup.Props & { size?: "lg"; layout?: "fullscreen"; showCloseButton?: boolean; overlayClassName?: string }>;
  DialogHeader: ComponentType<ComponentProps<"div">>;
  DialogTitle: ComponentType<BaseDialog.Title.Props>;
  Table: ComponentType<ComponentProps<"table">>;
  TableRow: ComponentType<ComponentProps<"tr">>;
  TableHead: ComponentType<ComponentProps<"th">>;
  TableCell: ComponentType<ComponentProps<"td">>;
  Tabs: ComponentType<Omit<BaseTabs.Root.Props, "value" | "defaultValue" | "onValueChange"> & { value?: string | null; onValueChange?: (value: string) => void }>;
  TabsList: ComponentType<BaseTabs.List.Props>;
  TabsTrigger: ComponentType<Omit<BaseTabs.Tab.Props, "value"> & { value: string }>;
  Tooltip: ComponentType<BaseTooltip.Root.Props>;
  TooltipProvider: ComponentType<BaseTooltip.Provider.Props>;
  TooltipTrigger: ComponentType<BaseTooltip.Trigger.Props>;
  TooltipContent: ComponentType<BaseTooltip.Popup.Props & Pick<BaseTooltip.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">>;
  DropdownMenu: ComponentType<{ trigger: ReactNode; items: AssistantUiDropdownMenuItem[]; align?: "left" | "right" }>;
  PanelSectionHeader: ComponentType<{ title: string; collapsed?: boolean; onToggle?: () => void; children?: ReactNode }>;
  AiModelPicker: ComponentType<{ id: string; value: string; onChange: (value: string) => void; models: AssistantUiModelInfo[]; explicit?: boolean; className?: string }>;

  useSettings: () => { displaySettings: AssistantUiDisplaySettings };
  useSaveSettings: () => { mutate: (settings: { chatModel: string; chatThinkingBudget: null } | { aiChatVoiceMode: VoiceChatMode }) => void; isError: boolean; isPending: boolean };
  useAiModelData: (selectedProviders: AiProvider[], keyStatus: Record<string, boolean>) => { aiModels?: AssistantUiModelsResponse; aiModelsFetching: boolean };
  modelsOrFallback: <T extends AssistantUiModelInfo>(provider: string, models: T[]) => (T | AssistantUiModelInfo)[];
  reasoningLevelLabels: Record<OpenAiReasoningLevel, string>;
  openSettings: (section: "ai") => void;

  isAiAnalysisConfigured: (settings: AssistantUiDisplaySettings) => boolean;
  isAiChatConfigured: (settings: AssistantUiDisplaySettings) => boolean;
  launchAiFeature: (aiConfigured: boolean, openFeature: () => void, configureAi: () => void) => void;
  localizeChatGptRecovery: (error: unknown) => string | null;
  downloadResponse: (res: Pick<Response, "headers" | "blob">, fallbackName: string) => Promise<void>;

  voice: AssistantUiVoiceHost;
  formatBytes: (bytes: number) => string;
  authenticatedFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  fetchCachedLapAnalysis: (lapId: number) => Promise<AssistantUiResponse>;
  deleteLapChatMessage: (lapId: string, messageId: string) => Promise<AssistantUiResponse>;
  compactChatThread: (threadId: string) => Promise<AssistantUiResponse>;
  fetchAiChatPricing: () => Promise<ChatGptPricingSnapshot>;
}
