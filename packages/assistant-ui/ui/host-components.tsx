import type { ComponentType } from "react";
import type { AssistantUiHost } from "../contracts";
import { useAssistantUiHost } from "./host";

type HostComponentKey =
  | "Button"
  | "Badge"
  | "Avatar"
  | "AvatarImage"
  | "AvatarFallback"
  | "Collapsible"
  | "CollapsibleTrigger"
  | "CollapsibleContent"
  | "Dialog"
  | "DialogTrigger"
  | "DialogContent"
  | "DialogHeader"
  | "DialogTitle"
  | "Table"
  | "TableRow"
  | "TableHead"
  | "TableCell"
  | "Tabs"
  | "TabsList"
  | "TabsTrigger"
  | "Tooltip"
  | "TooltipProvider"
  | "TooltipTrigger"
  | "TooltipContent"
  | "DropdownMenu"
  | "PanelSectionHeader"
  | "AiModelPicker";

// Stable module-level components that render the host-supplied implementation.
function bind<K extends HostComponentKey>(key: K): AssistantUiHost[K] {
  function Bound(props: object) {
    const Component = useAssistantUiHost()[key] as ComponentType<object>;
    return <Component {...props} />;
  }
  Bound.displayName = key;
  return Bound as unknown as AssistantUiHost[K];
}

export const Button = bind("Button");
export const Badge = bind("Badge");
export const Avatar = bind("Avatar");
export const AvatarImage = bind("AvatarImage");
export const AvatarFallback = bind("AvatarFallback");
export const Collapsible = bind("Collapsible");
export const CollapsibleTrigger = bind("CollapsibleTrigger");
export const CollapsibleContent = bind("CollapsibleContent");
export const Dialog = bind("Dialog");
export const DialogTrigger = bind("DialogTrigger");
export const DialogContent = bind("DialogContent");
export const DialogHeader = bind("DialogHeader");
export const DialogTitle = bind("DialogTitle");
export const Table = bind("Table");
export const TableRow = bind("TableRow");
export const TableHead = bind("TableHead");
export const TableCell = bind("TableCell");
export const Tabs = bind("Tabs");
export const TabsList = bind("TabsList");
export const TabsTrigger = bind("TabsTrigger");
export const Tooltip = bind("Tooltip");
export const TooltipProvider = bind("TooltipProvider");
export const TooltipTrigger = bind("TooltipTrigger");
export const TooltipContent = bind("TooltipContent");
export const DropdownMenu = bind("DropdownMenu");
export const PanelSectionHeader = bind("PanelSectionHeader");
export const AiModelPicker = bind("AiModelPicker");

export function useSettings() {
  return useAssistantUiHost().useSettings();
}
export function useSaveSettings() {
  return useAssistantUiHost().useSaveSettings();
}
export function useAiModelData(...args: Parameters<AssistantUiHost["useAiModelData"]>) {
  return useAssistantUiHost().useAiModelData(...args);
}
