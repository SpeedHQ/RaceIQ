import type { ReactNode } from "react";
import { SetupsProvider } from "@raceiq/setups/ui";
import type { GameCarOption, SetupsHost, Query, TrackMapBoundaries, TuneFormCar, TuneUsage } from "@raceiq/setups/contracts";
import { ChatPanel } from "@raceiq/assistant-ui/ui";
import { Button } from "@raceiq/client-ui/button";
import { Badge } from "@raceiq/client-ui/badge";
import { Card, CardContent } from "@raceiq/client-ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@raceiq/client-ui/table";
import { SortableTableHead } from "@raceiq/client-ui/sortable-table-head";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@raceiq/client-ui/tabs";
import { AppInput } from "@raceiq/client-ui/AppInput";
import { SearchSelect } from "@raceiq/client-ui/SearchSelect";
import { ToggleGroup03 } from "@raceiq/client-ui/toggle-group-03";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@raceiq/client-ui/dialog";
import { PanelSectionHeader } from "@raceiq/client-ui/panel-section-header";
import { SessionTypeBadge } from "@/components/SessionTypeBadge";
import { SetupRangeBar } from "@raceiq/client-ui/setup-range-bar";
import { SectorTimes } from "@/components/SectorTimes";
import { F1SetupModal } from "@/components/analyse/F1SetupModal";
import { AnalyseTrackPanel } from "@/components/analyse/AnalyseTrackPanel";
import { DEFAULT_TRACK_OVERLAYS } from "@/components/analyse/track-map/types";
import { useAlignedTelemetry } from "@raceiq/client-platform/hooks/aligned-telemetry";
import { useAccCarName, useResolveNames, useTracks, useTracksForGame } from "@raceiq/client-platform/hooks/catalog-queries";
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
import { useLapInsights, useLaps, useSetLapExcluded } from "@raceiq/client-platform/hooks/laps";
import { useSettings } from "@raceiq/client-platform/hooks/settings";
import { useImportTuneFile, useInspectCarSetup, usePlaceSetup, useSetupFileContent, useSetupFiles } from "@/hooks/setup-queries";
import { useTrackBoundaries, useTrackCorners, useTrackOutline, useTrackSectorBoundaries } from "@raceiq/client-platform/hooks/track-queries";
import { useCatalogTunes, useCloneCatalogTune, useCreateTune, useDeleteTune, useDuplicateTune, useLapIssues, useRefreshCommunityTunes, useUserTunes } from "@raceiq/client-platform/hooks/tunes";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import { isPitLine } from "@raceiq/client-platform/canvas/draw-track";
import { formatLapTime } from "@raceiq/client-platform/format/format";
import { syncCanvasSize } from "@raceiq/client-platform/canvas/canvas-size";
import { client } from "@/lib/rpc";
import { rpcJson } from "@raceiq/client-platform/rpc/rpc-json";
import { errorFromResponse } from "@raceiq/client-platform/rpc/rpc-error";
import { m } from "@raceiq/client-platform/messages";
import { getLocale } from "@raceiq/client-platform/runtime";
import { useRequiredGameId } from "@raceiq/client-platform/stores/game";
import { useTelemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { useUiStore } from "@raceiq/client-platform/stores/ui";
import { startHost } from "./setups-start-host";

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
