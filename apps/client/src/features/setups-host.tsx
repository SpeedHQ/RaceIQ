import type { ReactNode } from "react";
import { SetupsProvider } from "@raceiq/setups/ui";
import type { GameCarOption, SetupsHost, Query, TrackMapBoundaries, TuneFormCar, TuneUsage } from "@raceiq/setups/contracts";
import { ChatPanel } from "@raceiq/assistant-ui/ui";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SortableTableHead } from "@/components/ui/sortable-table-head";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AppInput } from "@/components/ui/AppInput";
import { SearchSelect } from "@/components/ui/SearchSelect";
import { ToggleGroup03 } from "@/components/shadcn-studio/toggle-group/toggle-group-03";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { PanelSectionHeader } from "@/components/ui/panel-section-header";
import { SessionTypeBadge } from "@/components/SessionTypeBadge";
import { SetupRangeBar } from "@/components/SetupRangeBar";
import { SectorTimes } from "@/components/SectorTimes";
import { F1SetupModal } from "@/components/analyse/F1SetupModal";
import { AnalyseTrackPanel } from "@/components/analyse/AnalyseTrackPanel";
import { DEFAULT_TRACK_OVERLAYS } from "@/components/analyse/track-map/types";
import { useAlignedTelemetry } from "@/hooks/aligned-telemetry";
import { useAccCarName, useResolveNames, useTracks, useTracksForGame } from "@/hooks/catalog-queries";
import {
  useAddBase,
  useCaptureSetup,
  useCreateExperiment,
  useExperiment,
  useExperimentArmComparison,
  useExperimentFocusHistory,
  useExperimentLapMetrics,
  useExperiments,
  useExperimentVersions,
  useImportableLaps,
  useImportLaps,
  useLineSpread,
  useAssignExperimentRunLaps,
  useConfirmExperimentRunSetup,
  useEndExperimentRun,
  useExperimentRun,
  useRestoreSetup,
  useResumeExperimentRun,
  useSaveSetupVersion,
  useSetExperimentTrack,
  useStartExperimentRun,
  useSetExperimentFocus,
  useSetHead,
  useSetTestNote,
} from "@/hooks/experiments";
import { useDeletedExperimentVersions, useExperimentHistory, useDeleteVersion, useRestoreVersion, useUndo } from "@/hooks/experiment-history";
import { useLapInsights, useLaps, useSetLapExcluded } from "@/hooks/laps";
import { useSettings } from "@/hooks/settings";
import { useImportTuneFile, useInspectCarSetup, usePlaceSetup, useSetupFileContent, useSetupFiles } from "@/hooks/setup-queries";
import { useTrackBoundaries, useTrackCorners, useTrackOutline, useTrackSectorBoundaries } from "@/hooks/track-queries";
import { useCatalogTunes, useCloneCatalogTune, useCreateTune, useDeleteTune, useDuplicateTune, useLapIssues, useRefreshCommunityTunes, useUserTunes } from "@/hooks/tunes";
import { useLocalStorage } from "@/hooks/useLocalStorage";
import { useUnits } from "@/hooks/useUnits";
import { isPitLine } from "@/lib/canvas/draw-track";
import { formatLapTime } from "@/lib/format";
import { syncCanvasSize } from "@/lib/rendering/canvas-size";
import { client } from "@/lib/rpc";
import { rpcJson } from "@/lib/rpc-json";
import { errorFromResponse } from "@/lib/rpc-error";
import { m } from "@/paraglide/messages";
import { getLocale } from "@/paraglide/runtime";
import { useRequiredGameId } from "@/stores/game";
import { useTelemetryStore } from "@/stores/telemetry";
import { startHost } from "./setups-start-host";
import { useUiStore } from "@/stores/ui";

const setupsHost: SetupsHost = {
  ...startHost,
  useExperimentRun, useStartExperimentRun, useConfirmExperimentRunSetup, useResumeExperimentRun, useEndExperimentRun, useAssignExperimentRunLaps,
  useRestoreSetup, useSaveSetupVersion, useSetExperimentTrack,
  m, Button, Badge, Card, CardContent, Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  SortableTableHead, Tabs, TabsContent, TabsList, TabsTrigger, AppInput, SearchSelect, ToggleGroup03,
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  PanelSectionHeader, SessionTypeBadge, SetupRangeBar, SectorTimes, F1SetupModal, ChatPanel, AnalyseTrackPanel,
  DEFAULT_TRACK_OVERLAYS,
  getLocale, formatLapTime, isPitLine, syncCanvasSize, useLocalStorage, useRequiredGameId, useUiStore, useTelemetryStore, useSettings, useUnits,
  fetchCars: async (gameId) => {
    const response = await client.api.cars.$get({}, { headers: { "X-Game-Id": gameId } });
    if (!response.ok) throw await errorFromResponse(response);
    return (await response.json()) as unknown as TuneFormCar[];
  },
  fetchAccCars: async () => (await client.api.acc.cars.$get()).json() as Promise<{ id: number; name: string; class?: string }[]>,
  fetchAcEvoCars: async () => (await client.api["ac-evo"].cars.$get()).json() as Promise<GameCarOption[]>,
  fetchTuneUsage: async (id) => rpcJson<TuneUsage>(await client.api.tunes[":id"].usage.$get({ param: { id: String(id) } })),
  useLaps: () => useLaps(), useSetLapExcluded, useLapIssues, useLapInsights, useAlignedTelemetry, useResolveNames, useAccCarName,
  useTracks, useTracksForGame, useTrackOutline,
  // trackBoundariesOptions types its data as unknown; the endpoint returns TrackMapBoundaries | null.
  useTrackBoundaries: (trackId, gameId) => useTrackBoundaries(trackId, gameId) as unknown as Query<TrackMapBoundaries | null>,
  useTrackCorners, useTrackSectorBoundaries,
  useExperiments, useExperiment, useCreateExperiment, useSetExperimentFocus, useExperimentFocusHistory, useExperimentVersions,
  useDeletedExperimentVersions, useExperimentArmComparison, useLineSpread, useExperimentLapMetrics, useExperimentHistory,
  useImportableLaps, useImportLaps, useSetTestNote, useSetHead, useCaptureSetup, useAddBase, useDeleteVersion, useRestoreVersion, useUndo,
  useUserTunes, useCatalogTunes, useCloneCatalogTune, useCreateTune, useDeleteTune, useDuplicateTune, useRefreshCommunityTunes,
  useSetupFiles, useSetupFileContent, useInspectCarSetup, usePlaceSetup, useImportTuneFile,
};

export function SetupsHostProvider({ children }: { children: ReactNode }) {
  return <SetupsProvider host={setupsHost}>{children}</SetupsProvider>;
}
