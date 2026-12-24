import type { ReactNode } from "react";
import { SettingsProvider } from "@raceiq/settings/ui";
import type { SettingsHost } from "@raceiq/settings/contracts";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldSet, FieldTitle } from "@/components/ui/field";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { RecordingLayoutMigration } from "@/components/RecordingLayoutMigration";
import { SessionCleanupDialog } from "@/components/SessionCleanupDialog";
import { SessionDownsampleDialog } from "@/components/SessionDownsampleDialog";
import { SessionDownsampleSkipSummary } from "@/components/SessionDownsampleSkipSummary";
import { ReleaseNotes } from "@/components/ReleaseNotes";
import { ClassificationMigrationMaintenance } from "@/components/ClassificationMigration";
import { ProcessingMaintenance } from "@/components/ProcessingMaintenance";
import { AccessSection } from "@/components/security/AccessSection";
import { AccessSetupForm, accessErrorMessage } from "@/components/security/AccessSetupForm";
import { useSaveSettings, useSettings } from "@/hooks/settings";
import { useDashboardAuth } from "@/lib/dashboard-auth";
import { useMoveRecordingDirectory, usePreflightRecordingDirectory, useRecordingDirectoryStatus, useRecordingLayoutMigration, useSelectRecordingDirectory, useStartRecordingLayoutMigration } from "@/hooks/recording-storage";
import { useSessionDownsampleStatus } from "@/hooks/session-downsample";
import { useSessions } from "@/hooks/session-queries";
import { previewOpponentRemoval, useOpponentRemovalStatus, useStartOpponentRemoval } from "@/hooks/opponent-removal";
import { queryKeys } from "@/hooks/query-keys";
import { authenticatedFetch, client } from "@/lib/rpc";
import { formatBytes } from "@/lib/format-bytes";
import { previewRecordingDirectories } from "@/lib/recording-storage-paths";
import { applyLocale } from "@/lib/locale";
import { getSteeringLock, getWheelStyle, STEER_LOCK_KEY, WHEEL_STYLE_KEY, getSoundEnabled, setSoundEnabled, getSoundVolume, setSoundVolume, getCountdownVolume, setCountdownVolume, SOUND_PRESETS, getSoundType, setSoundType, getSoundUrl, setSoundUrl } from "@/lib/settings-storage";
import { playBlip, preloadSound, previewCountdownTone, removeCachedSound } from "@/lib/sound";
import { playProximityBeep } from "@raceiq/live-engineer/ui";
import { telemetryStore, useTelemetryStore } from "@/stores/telemetry";
import { uiStore } from "@/stores/ui";
import { m } from "@/paraglide/messages";
import { getLocale } from "@/paraglide/runtime";
import { LiveEngineerPackageStep, LiveEngineerSection, LiveEngineerVoiceUpdateCard, useLiveEngineerVoicePackOnboarding } from "@raceiq/live-engineer/ui";

const settingsHost: SettingsHost = {
  m, getLocale, accessErrorMessage, client,
  authenticatedFetch, queryKeys, uiStore, telemetryStore,
  Button, Label, Input, Switch, SearchSelect, Badge, Alert, AlertDescription, AlertTitle,
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Tabs, TabsContent, TabsList, TabsTrigger,
  Field, FieldContent, FieldDescription, FieldLabel, FieldSet, FieldTitle,
  Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle,
  RecordingLayoutMigration, SessionCleanupDialog, SessionDownsampleDialog, SessionDownsampleSkipSummary,
  ReleaseNotes, ClassificationMigrationMaintenance, ProcessingMaintenance, AccessSection, AccessSetupForm,
  LiveEngineerSection, LiveEngineerVoiceUpdateCard, LiveEngineerPackageStep,
  useSettings, useSaveSettings, useTelemetryStore, useDashboardAuth,
  useSelectRecordingDirectory, useRecordingDirectoryStatus, useRecordingLayoutMigration, useStartRecordingLayoutMigration,
  useMoveRecordingDirectory, usePreflightRecordingDirectory, useSessionDownsampleStatus, useSessions,
  useOpponentRemovalStatus, useStartOpponentRemoval, useLiveEngineerVoicePackOnboarding,
  formatBytes, previewRecordingDirectories, previewOpponentRemoval, applyLocale,
  getSteeringLock, getWheelStyle, STEER_LOCK_KEY, WHEEL_STYLE_KEY,
  getSoundEnabled, setSoundEnabled, getSoundVolume, setSoundVolume, getCountdownVolume, setCountdownVolume, SOUND_PRESETS, getSoundType, setSoundType, getSoundUrl, setSoundUrl,
  playBlip, preloadSound, removeCachedSound, previewCountdownTone,
  previewProximityBeep: (volume) => playProximityBeep(0, volume),
};

export function SettingsHostProvider({ children }: { children: ReactNode }) {
  return <SettingsProvider host={settingsHost}>{children}</SettingsProvider>;
}
