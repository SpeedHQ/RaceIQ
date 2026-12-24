import type { ComponentProps } from "react";
import type { SettingsHost, SettingsTelemetryState } from "../contracts";
import { useSettingsHost } from "./host";

// Components and hooks the host supplies, re-exposed under their design-system
// names so feature code reads like ordinary imports while the app stays the owner.

export function Button(props: ComponentProps<SettingsHost["Button"]>) {
  const HostButton = useSettingsHost().Button;
  return <HostButton {...props} />;
}
export function Label(props: ComponentProps<SettingsHost["Label"]>) {
  const HostLabel = useSettingsHost().Label;
  return <HostLabel {...props} />;
}
export function Input(props: ComponentProps<SettingsHost["Input"]>) {
  const HostInput = useSettingsHost().Input;
  return <HostInput {...props} />;
}
export function Switch(props: ComponentProps<SettingsHost["Switch"]>) {
  const HostSwitch = useSettingsHost().Switch;
  return <HostSwitch {...props} />;
}
export function SearchSelect(props: ComponentProps<SettingsHost["SearchSelect"]>) {
  const HostSearchSelect = useSettingsHost().SearchSelect;
  return <HostSearchSelect {...props} />;
}
export function Badge(props: ComponentProps<SettingsHost["Badge"]>) {
  const HostBadge = useSettingsHost().Badge;
  return <HostBadge {...props} />;
}
export function Alert(props: ComponentProps<SettingsHost["Alert"]>) {
  const HostAlert = useSettingsHost().Alert;
  return <HostAlert {...props} />;
}
export function AlertTitle(props: ComponentProps<SettingsHost["AlertTitle"]>) {
  const HostAlertTitle = useSettingsHost().AlertTitle;
  return <HostAlertTitle {...props} />;
}
export function AlertDescription(props: ComponentProps<SettingsHost["AlertDescription"]>) {
  const HostAlertDescription = useSettingsHost().AlertDescription;
  return <HostAlertDescription {...props} />;
}
export function Dialog(props: ComponentProps<SettingsHost["Dialog"]>) {
  const HostDialog = useSettingsHost().Dialog;
  return <HostDialog {...props} />;
}
export function DialogContent(props: ComponentProps<SettingsHost["DialogContent"]>) {
  const HostDialogContent = useSettingsHost().DialogContent;
  return <HostDialogContent {...props} />;
}
export function DialogHeader(props: ComponentProps<SettingsHost["DialogHeader"]>) {
  const HostDialogHeader = useSettingsHost().DialogHeader;
  return <HostDialogHeader {...props} />;
}
export function DialogFooter(props: ComponentProps<SettingsHost["DialogFooter"]>) {
  const HostDialogFooter = useSettingsHost().DialogFooter;
  return <HostDialogFooter {...props} />;
}
export function DialogTitle(props: ComponentProps<SettingsHost["DialogTitle"]>) {
  const HostDialogTitle = useSettingsHost().DialogTitle;
  return <HostDialogTitle {...props} />;
}
export function DialogDescription(props: ComponentProps<SettingsHost["DialogDescription"]>) {
  const HostDialogDescription = useSettingsHost().DialogDescription;
  return <HostDialogDescription {...props} />;
}
export function Tabs(props: ComponentProps<SettingsHost["Tabs"]>) {
  const HostTabs = useSettingsHost().Tabs;
  return <HostTabs {...props} />;
}
export function TabsList(props: ComponentProps<SettingsHost["TabsList"]>) {
  const HostTabsList = useSettingsHost().TabsList;
  return <HostTabsList {...props} />;
}
export function TabsTrigger(props: ComponentProps<SettingsHost["TabsTrigger"]>) {
  const HostTabsTrigger = useSettingsHost().TabsTrigger;
  return <HostTabsTrigger {...props} />;
}
export function TabsContent(props: ComponentProps<SettingsHost["TabsContent"]>) {
  const HostTabsContent = useSettingsHost().TabsContent;
  return <HostTabsContent {...props} />;
}
export function Field(props: ComponentProps<SettingsHost["Field"]>) {
  const HostField = useSettingsHost().Field;
  return <HostField {...props} />;
}
export function FieldSet(props: ComponentProps<SettingsHost["FieldSet"]>) {
  const HostFieldSet = useSettingsHost().FieldSet;
  return <HostFieldSet {...props} />;
}
export function FieldContent(props: ComponentProps<SettingsHost["FieldContent"]>) {
  const HostFieldContent = useSettingsHost().FieldContent;
  return <HostFieldContent {...props} />;
}
export function FieldLabel(props: ComponentProps<SettingsHost["FieldLabel"]>) {
  const HostFieldLabel = useSettingsHost().FieldLabel;
  return <HostFieldLabel {...props} />;
}
export function FieldTitle(props: ComponentProps<SettingsHost["FieldTitle"]>) {
  const HostFieldTitle = useSettingsHost().FieldTitle;
  return <HostFieldTitle {...props} />;
}
export function FieldDescription(props: ComponentProps<SettingsHost["FieldDescription"]>) {
  const HostFieldDescription = useSettingsHost().FieldDescription;
  return <HostFieldDescription {...props} />;
}
export function Card(props: ComponentProps<SettingsHost["Card"]>) {
  const HostCard = useSettingsHost().Card;
  return <HostCard {...props} />;
}
export function CardHeader(props: ComponentProps<SettingsHost["CardHeader"]>) {
  const HostCardHeader = useSettingsHost().CardHeader;
  return <HostCardHeader {...props} />;
}
export function CardTitle(props: ComponentProps<SettingsHost["CardTitle"]>) {
  const HostCardTitle = useSettingsHost().CardTitle;
  return <HostCardTitle {...props} />;
}
export function CardDescription(props: ComponentProps<SettingsHost["CardDescription"]>) {
  const HostCardDescription = useSettingsHost().CardDescription;
  return <HostCardDescription {...props} />;
}
export function CardContent(props: ComponentProps<SettingsHost["CardContent"]>) {
  const HostCardContent = useSettingsHost().CardContent;
  return <HostCardContent {...props} />;
}
export function CardFooter(props: ComponentProps<SettingsHost["CardFooter"]>) {
  const HostCardFooter = useSettingsHost().CardFooter;
  return <HostCardFooter {...props} />;
}
export function RecordingLayoutMigration(props: ComponentProps<SettingsHost["RecordingLayoutMigration"]>) {
  const HostRecordingLayoutMigration = useSettingsHost().RecordingLayoutMigration;
  return <HostRecordingLayoutMigration {...props} />;
}
export function SessionCleanupDialog(props: ComponentProps<SettingsHost["SessionCleanupDialog"]>) {
  const HostSessionCleanupDialog = useSettingsHost().SessionCleanupDialog;
  return <HostSessionCleanupDialog {...props} />;
}
export function SessionDownsampleDialog(props: ComponentProps<SettingsHost["SessionDownsampleDialog"]>) {
  const HostSessionDownsampleDialog = useSettingsHost().SessionDownsampleDialog;
  return <HostSessionDownsampleDialog {...props} />;
}
export function SessionDownsampleSkipSummary(props: ComponentProps<SettingsHost["SessionDownsampleSkipSummary"]>) {
  const HostSessionDownsampleSkipSummary = useSettingsHost().SessionDownsampleSkipSummary;
  return <HostSessionDownsampleSkipSummary {...props} />;
}
export function ReleaseNotes(props: ComponentProps<SettingsHost["ReleaseNotes"]>) {
  const HostReleaseNotes = useSettingsHost().ReleaseNotes;
  return <HostReleaseNotes {...props} />;
}
export function ClassificationMigrationMaintenance(props: ComponentProps<SettingsHost["ClassificationMigrationMaintenance"]>) {
  const HostClassificationMigrationMaintenance = useSettingsHost().ClassificationMigrationMaintenance;
  return <HostClassificationMigrationMaintenance {...props} />;
}
export function ProcessingMaintenance(props: ComponentProps<SettingsHost["ProcessingMaintenance"]>) {
  const HostProcessingMaintenance = useSettingsHost().ProcessingMaintenance;
  return <HostProcessingMaintenance {...props} />;
}
export function AccessSection(props: ComponentProps<SettingsHost["AccessSection"]>) {
  const HostAccessSection = useSettingsHost().AccessSection;
  return <HostAccessSection {...props} />;
}
export function AccessSetupForm(props: ComponentProps<SettingsHost["AccessSetupForm"]>) {
  const HostAccessSetupForm = useSettingsHost().AccessSetupForm;
  return <HostAccessSetupForm {...props} />;
}

export function useSettings(...args: Parameters<SettingsHost["useSettings"]>) {
  return useSettingsHost().useSettings(...args);
}
export function useSaveSettings(...args: Parameters<SettingsHost["useSaveSettings"]>) {
  return useSettingsHost().useSaveSettings(...args);
}
export function LiveEngineerVoiceUpdateCard(props: ComponentProps<SettingsHost["LiveEngineerVoiceUpdateCard"]>) {
  const HostLiveEngineerVoiceUpdateCard = useSettingsHost().LiveEngineerVoiceUpdateCard;
  return <HostLiveEngineerVoiceUpdateCard {...props} />;
}
export function LiveEngineerSection(props: ComponentProps<SettingsHost["LiveEngineerSection"]>) {
  const HostLiveEngineerSection = useSettingsHost().LiveEngineerSection;
  return <HostLiveEngineerSection {...props} />;
}
export function LiveEngineerPackageStep(props: ComponentProps<SettingsHost["LiveEngineerPackageStep"]>) {
  const HostLiveEngineerPackageStep = useSettingsHost().LiveEngineerPackageStep;
  return <HostLiveEngineerPackageStep {...props} />;
}
export function useLiveEngineerVoicePackOnboarding(...args: Parameters<SettingsHost["useLiveEngineerVoicePackOnboarding"]>) {
  return useSettingsHost().useLiveEngineerVoicePackOnboarding(...args);
}
export function useDashboardAuth(...args: Parameters<SettingsHost["useDashboardAuth"]>) {
  return useSettingsHost().useDashboardAuth(...args);
}
export function useSelectRecordingDirectory(...args: Parameters<SettingsHost["useSelectRecordingDirectory"]>) {
  return useSettingsHost().useSelectRecordingDirectory(...args);
}
export function useRecordingDirectoryStatus(...args: Parameters<SettingsHost["useRecordingDirectoryStatus"]>) {
  return useSettingsHost().useRecordingDirectoryStatus(...args);
}
export function useRecordingLayoutMigration(...args: Parameters<SettingsHost["useRecordingLayoutMigration"]>) {
  return useSettingsHost().useRecordingLayoutMigration(...args);
}
export function useStartRecordingLayoutMigration(...args: Parameters<SettingsHost["useStartRecordingLayoutMigration"]>) {
  return useSettingsHost().useStartRecordingLayoutMigration(...args);
}
export function useMoveRecordingDirectory(...args: Parameters<SettingsHost["useMoveRecordingDirectory"]>) {
  return useSettingsHost().useMoveRecordingDirectory(...args);
}
export function usePreflightRecordingDirectory(...args: Parameters<SettingsHost["usePreflightRecordingDirectory"]>) {
  return useSettingsHost().usePreflightRecordingDirectory(...args);
}
export function useSessionDownsampleStatus(...args: Parameters<SettingsHost["useSessionDownsampleStatus"]>) {
  return useSettingsHost().useSessionDownsampleStatus(...args);
}
export function useSessions(...args: Parameters<SettingsHost["useSessions"]>) {
  return useSettingsHost().useSessions(...args);
}
export function useOpponentRemovalStatus(...args: Parameters<SettingsHost["useOpponentRemovalStatus"]>) {
  return useSettingsHost().useOpponentRemovalStatus(...args);
}
export function useStartOpponentRemoval(...args: Parameters<SettingsHost["useStartOpponentRemoval"]>) {
  return useSettingsHost().useStartOpponentRemoval(...args);
}
export function useTelemetryStore<T>(selector: (state: SettingsTelemetryState) => T): T {
  return useSettingsHost().useTelemetryStore(selector);
}
