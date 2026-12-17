import type { ComponentProps } from "react";
import type { LiveEngineerHost } from "../contracts/ui-host";
import { useLiveEngineerHost } from "./host";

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
export function useSettings() {
  return useLiveEngineerHost().useSettings();
}
export function useSaveSettings() {
  return useLiveEngineerHost().useSaveSettings();
}
export function useMessages() {
  return useLiveEngineerHost().m;
}
export function Input(props: ComponentProps<LiveEngineerHost["Input"]>) {
  const HostInput = useLiveEngineerHost().Input;
  return <HostInput {...props} />;
}
export function NativeSelect(props: ComponentProps<LiveEngineerHost["NativeSelect"]>) {
  const HostNativeSelect = useLiveEngineerHost().NativeSelect;
  return <HostNativeSelect {...props} />;
}
