import type { ComponentProps } from "react";
import type { LiveEngineerHost } from "../contracts/ui-host";
import { useLiveEngineerHost } from "./host";

export function Tabs(props: ComponentProps<LiveEngineerHost["Tabs"]>) {
  const HostTabs = useLiveEngineerHost().Tabs;
  return <HostTabs {...props} />;
}
export function TabsList(props: ComponentProps<LiveEngineerHost["TabsList"]>) {
  const HostTabsList = useLiveEngineerHost().TabsList;
  return <HostTabsList {...props} />;
}
export function TabsTrigger(props: ComponentProps<LiveEngineerHost["TabsTrigger"]>) {
  const HostTabsTrigger = useLiveEngineerHost().TabsTrigger;
  return <HostTabsTrigger {...props} />;
}
export function TabsContent(props: ComponentProps<LiveEngineerHost["TabsContent"]>) {
  const HostTabsContent = useLiveEngineerHost().TabsContent;
  return <HostTabsContent {...props} />;
}
export function Button(props: ComponentProps<LiveEngineerHost["Button"]>) {
  const HostButton = useLiveEngineerHost().Button;
  return <HostButton {...props} />;
}
export function Dialog(props: ComponentProps<LiveEngineerHost["Dialog"]>) {
  const HostDialog = useLiveEngineerHost().Dialog;
  return <HostDialog {...props} />;
}
export function DialogTrigger(props: ComponentProps<LiveEngineerHost["DialogTrigger"]>) {
  const HostDialogTrigger = useLiveEngineerHost().DialogTrigger;
  return <HostDialogTrigger {...props} />;
}
export function DialogContent(props: ComponentProps<LiveEngineerHost["DialogContent"]>) {
  const HostDialogContent = useLiveEngineerHost().DialogContent;
  return <HostDialogContent {...props} />;
}
export function DialogHeader(props: ComponentProps<LiveEngineerHost["DialogHeader"]>) {
  const HostDialogHeader = useLiveEngineerHost().DialogHeader;
  return <HostDialogHeader {...props} />;
}
export function DialogTitle(props: ComponentProps<LiveEngineerHost["DialogTitle"]>) {
  const HostDialogTitle = useLiveEngineerHost().DialogTitle;
  return <HostDialogTitle {...props} />;
}
export function DialogDescription(props: ComponentProps<LiveEngineerHost["DialogDescription"]>) {
  const HostDialogDescription = useLiveEngineerHost().DialogDescription;
  return <HostDialogDescription {...props} />;
}
export function useSettings(options?: { enabled?: boolean }) {
  return useLiveEngineerHost().useSettings(options);
}
export function useSaveSettings() {
  return useLiveEngineerHost().useSaveSettings();
}
export function useMessages() {
  return useLiveEngineerHost().m;
}
export function SearchSelect(props: ComponentProps<LiveEngineerHost["SearchSelect"]>) {
  const HostSearchSelect = useLiveEngineerHost().SearchSelect;
  return <HostSearchSelect {...props} />;
}
export function Input(props: ComponentProps<LiveEngineerHost["Input"]>) {
  const HostInput = useLiveEngineerHost().Input;
  return <HostInput {...props} />;
}
