import type { ReactNode } from "react";
import { SettingsProvider } from "@raceiq/settings/ui";
import type { SettingsHost } from "@raceiq/settings/contracts";
import { Button } from "@raceiq/client-ui/button";
import { Label } from "@raceiq/client-ui/label";
import { Input } from "@raceiq/client-ui/input";
import { Switch } from "@raceiq/client-ui/switch";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { Badge } from "@raceiq/client-ui/badge";
import { Alert, AlertDescription, AlertTitle } from "@raceiq/client-ui/alert";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { Field, FieldContent, FieldDescription, FieldLabel, FieldSet, FieldTitle } from "@raceiq/client-ui/field";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@raceiq/client-ui/card";
import { RecordingLayoutMigration } from "@/components/RecordingLayoutMigration";
import { SessionCleanupDialog } from "@/components/SessionCleanupDialog";
import { SessionDownsampleDialog } from "@/components/SessionDownsampleDialog";
import { SessionDownsampleSkipSummary } from "@/components/SessionDownsampleSkipSummary";
import { ReleaseNotes } from "@/components/ReleaseNotes";
import { ClassificationMigrationMaintenance } from "@/components/ClassificationMigration";
import { ProcessingMaintenance } from "@/components/ProcessingMaintenance";
import { AccessSection } from "@/components/security/AccessSection";
import { AccessSetupForm, accessErrorMessage } from "@/components/security/AccessSetupForm";
import { useSaveSettings, useSettings } from "@raceiq/client-platform/hooks/settings";
import { useDashboardAuth } from "@raceiq/client-platform/rpc/dashboard-auth";
import { useMoveRecordingDirectory, usePreflightRecordingDirectory, useRecordingDirectoryStatus, useRecordingLayoutMigration, useSelectRecordingDirectory, useStartRecordingLayoutMigration } from "@/hooks/recording-storage";
import { useSessionDownsampleStatus } from "@/hooks/session-downsample";
import { useSessions } from "@raceiq/client-platform/hooks/session-queries";
import { previewOpponentRemoval, useOpponentRemovalStatus, useStartOpponentRemoval } from "@/hooks/opponent-removal";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { client } from "@/lib/rpc";
import { authenticatedFetch } from "@raceiq/client-platform/rpc/client";
import { formatBytes } from "@/lib/format-bytes";
import { previewRecordingDirectories } from "@/lib/recording-storage-paths";
import { applyLocale } from "@raceiq/client-platform/format/locale";
import { getSteeringLock, getWheelStyle, STEER_LOCK_KEY, WHEEL_STYLE_KEY, getSoundEnabled, setSoundEnabled, getSoundVolume, setSoundVolume, getCountdownVolume, setCountdownVolume, SOUND_PRESETS, getSoundType, setSoundType, getSoundUrl, setSoundUrl } from "@raceiq/client-platform/settings/settings-storage";
import { playBlip, preloadSound, previewCountdownTone, removeCachedSound } from "@raceiq/client-platform/media/sound";
import { telemetryStore, useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { LiveEngineerPackageStep, LiveEngineerSection, LiveEngineerVoiceUpdateCard, useLiveEngineerVoicePackOnboarding } from "@raceiq/live-engineer/ui";

function previewProximityBeep(volume: number) {
  void client.api["live-engineer"]["beep-preview"].$post({ json: { volume } })
    .then((response) => { if (!response.ok) console.warn(`[Settings] Beep preview failed: ${response.status}`); })
    .catch((error: unknown) => console.warn("[Settings] Beep preview failed", error));
}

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
  previewProximityBeep,
};

export function SettingsHostProvider({ children }: { children: ReactNode }) {
  return <SettingsProvider host={settingsHost}>{children}</SettingsProvider>;
}
