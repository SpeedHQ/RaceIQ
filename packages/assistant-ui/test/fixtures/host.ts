import { createElement, type ComponentType, type ReactNode } from "react";
import type { AssistantUiHost, AssistantUiMessages } from "../../contracts";

function unexpectedCall(): never { throw new Error("Unexpected host operation in presentation test"); }

// Every message renders as its own key, so presentation tests can assert on copy identity.
export const m = new Proxy({}, { get: (_target, key) => () => String(key) }) as AssistantUiMessages;

function element(tag: string): ComponentType<{ children?: ReactNode }> {
  return ({ children }) => createElement(tag, null, children);
}

export const host: AssistantUiHost = {
  m,
  getLocale: () => "en",
  Button: ({ children, render: _render, ...props }) => createElement("button", { type: "button", ...(props as object) }, children as ReactNode),
  Badge: ({ children }) => createElement("span", null, children),
  Avatar: element("span"),
  AvatarImage: element("span"),
  AvatarFallback: element("span"),
  Collapsible: element("div"),
  CollapsibleTrigger: element("button"),
  CollapsibleContent: element("div"),
  Dialog: element("div"),
  DialogTrigger: element("button"),
  DialogContent: element("div"),
  DialogHeader: element("div"),
  DialogTitle: element("h2"),
  Table: element("table"),
  TableRow: element("tr"),
  TableHead: element("th"),
  TableCell: element("td"),
  Tabs: element("div"),
  TabsList: element("div"),
  TabsTrigger: element("button"),
  Tooltip: element("div"),
  TooltipProvider: element("div"),
  TooltipTrigger: element("button"),
  TooltipContent: element("div"),
  DropdownMenu: ({ trigger }) => createElement("div", null, trigger),
  PanelSectionHeader: ({ title }) => createElement("div", null, title),
  AiModelPicker: ({ value }) => createElement("span", null, value),
  useSettings: () => ({ displaySettings: {} }),
  useSaveSettings: () => ({ mutate: () => undefined, isError: false, isPending: false }),
  useAiModelData: () => ({ aiModelsFetching: false }),
  modelsOrFallback: (_provider, models) => models,
  reasoningLevelLabels: { none: "None", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "XHigh", max: "Max" },
  openSettings: unexpectedCall,
  isAiAnalysisConfigured: () => false,
  isAiChatConfigured: () => false,
  launchAiFeature: (aiConfigured, openFeature, configureAi) => (aiConfigured ? openFeature() : configureAi()),
  localizeChatGptRecovery: () => null,
  downloadResponse: unexpectedCall,
  voice: {
    modelStatus: unexpectedCall,
    installModel: unexpectedCall,
    listenUrl: unexpectedCall,
    synthesize: unexpectedCall,
    workletUrl: "",
    createPlayer: unexpectedCall,
    useCalloutActive: () => false,
    useRouteKey: () => "",
  },
  formatBytes: unexpectedCall,
  authenticatedFetch: unexpectedCall,
  fetchCachedLapAnalysis: unexpectedCall,
  deleteLapChatMessage: unexpectedCall,
  compactChatThread: unexpectedCall,
  fetchAiChatPricing: unexpectedCall,
};
