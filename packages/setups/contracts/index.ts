import type { ComponentProps, ComponentType, ReactNode } from "react";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import type { Button as BaseButton } from "@base-ui/react/button";
import type { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { UIMessage } from "ai";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ExperimentFocus } from "@raceiq/shared/racing/experiments/focus";
import type { SetupContentSection } from "@raceiq/shared/racing/setups/content";
import type { LiveSectorData, LivePitData } from "@raceiq/shared/racing/live/types";
import type { F1CarSetup } from "@raceiq/shared/telemetry/f1-2025";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { AlignedLapSet } from "@raceiq/analysis-core/racing/laps/alignment/types";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import type { LineSpreadTrace } from "@raceiq/analysis-core/racing/laps/consistency-types";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import type {
  CatalogTune,
  CreateExperimentInput,
  Experiment,
  ExperimentActionRow,
  ExperimentArmComparison,
  ExperimentFocusEvent,
  ExperimentGameId,
  ExperimentLapMetric,
  ExperimentVersion,
  GameCarOption,
  LiveTelemetryView,
  StartExperimentRunInput,
  PitLine,
  Point,
  TrackCorner,
  TrackMapBoundaries,
  TrackOutlineData,
  TrackOverlays,
  TuneFormCar,
  TuneUsage,
} from "./types";
import type { SetupsMessages } from "./messages";
import type { StartHost } from "./start";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
export type { SetupsMessages, SetupsMessageKey } from "./messages";
export type * from "./types";
export type * from "./start";

export type ImportableLap = LapMeta & { setupFingerprint?: string | null; setupSummary?: string | null };
export type AlignedTelemetryRequest = { step: 1 } | { step: 0.1; start: number; end: number };
export type SetupFilesResult = {
  baseDir: string | null;
  files: { carModel: string; trackName: string; fileName: string; absolutePath: string }[];
  tracks?: string[];
  trackNames?: Record<string, string>;
  trackAliases?: Record<string, string[]>;
  cars?: { model: string; name: string }[];
  error?: string;
};
export type SetupFileContentResult = {
  fileName: string;
  kind: "json" | "carsetup";
  presetId: string | null;
  formatted: string | null;
  sections: SetupContentSection[] | null;
  setup: Record<string, unknown> | null;
  error?: string;
};
export type InspectedCarSetup = {
  presetId: string | null;
  carModel: string | null;
  carName: string | null;
  knownCar: boolean;
  sections: SetupContentSection[];
  knobs: Record<string, number>;
};
export type PlaceSetupInput = {
  gameId: "acc" | "ac-evo";
  carName: string;
  trackName: string;
  fileName: string;
  content?: unknown;
  contentBase64?: string;
};
export type ImportTuneFileInput = {
  gameId: "acc" | "ac-evo";
  filePath?: string;
  fileName?: string;
  contentBase64?: string;
  name?: string;
  author?: string;
  carId: string;
  category?: string;
};
export type SetupsTelemetryState = {
  sessionLaps: LapMeta[];
  pit: LivePitData | null;
  sectors: LiveSectorData | null;
  temperatureUnit: "C" | "F";
  telemetryView: LiveTelemetryView | null;
};
export type SetupsUnits = {
  temp: (celsius: number) => number;
  tempLabel: string;
  temperatureUnit: "C" | "F";
};
export type SetupsChatPanelProps = {
  kind: "experiment";
  api: string;
  keyTerms?: string[];
  fetchHistory: (gen?: number) => Promise<UIMessage[]>;
  historyQueryKey: unknown[];
  remountKey?: string;
  onFinish?: () => void;
  extraBody?: Record<string, unknown>;
  compactThreadId?: string;
};
export type AnalyseTrackPanelProps = {
  gameId?: GameId;
  telemetry: SemanticAnalysisFrame[];
  cursorIdx: number;
  outline: Point[] | null;
  closed?: boolean;
  boundaries: TrackMapBoundaries | null;
  pitLines?: PitLine[] | null;
  sectors: { sectorStarts: number[]; sectorCount: number } | null;
  segments: { type: string; name: string; startFrac: number; endFrac: number }[] | null;
  currentFrame: SemanticAnalysisFrame | null;
  rotateWithCar: boolean;
  trackOverlays: TrackOverlays;
  mapZoom: number;
  showTrace?: boolean;
  onRotateWithCarToggle: () => void;
  onMapZoomChange: (updater: (z: number) => number) => void;
  hideSteeringOverlay?: boolean;
  weatherBottomRight?: boolean;
};

/** The slice of a TanStack query result the feature reads. */
export type Query<T> = Pick<UseQueryResult<T, Error>, "isLoading" | "isPending" | "isPlaceholderData" | "isFetching" | "isError" | "error" | "refetch"> & { data: T | undefined };
type Mutation<TData, TVars> = UseMutationResult<TData, Error, TVars>;

type ButtonVariant = "app-outline" | "app-primary" | "app-ghost" | "app-danger" | "selected-toggle" | "focus-option-selected" | "focus-option" | "focus-toggle-driver" | "focus-toggle-setup" | "focus-toggle" | "form-section-toggle";

export interface SetupsHost extends StartHost {
  m: SetupsMessages;
  Button: ComponentType<BaseButton.Props & { variant?: ButtonVariant; size?: "app-sm" | "app-md" | "icon-xs" | "icon-sm" }>;
  Badge: ComponentType<ComponentProps<"span"> & { variant?: "neutral" | "success" | "form-section-empty"; size?: "compact" | "default" }>;
  Card: ComponentType<ComponentProps<"div"> & { size?: "sm"; variant?: "form-section" }>;
  CardContent: ComponentType<ComponentProps<"div">>;
  Table: ComponentType<ComponentProps<"table">>;
  TableBody: ComponentType<ComponentProps<"tbody">>;
  TableCell: ComponentType<ComponentProps<"td">>;
  TableHead: ComponentType<ComponentProps<"th">>;
  TableHeader: ComponentType<ComponentProps<"thead">>;
  TableRow: ComponentType<ComponentProps<"tr">>;
  SortableTableHead: ComponentType<Omit<ComponentProps<"th">, "onClick" | "aria-sort"> & { direction?: "ascending" | "descending"; onSort: () => void }>;
  Tabs: ComponentType<{ value: string; onValueChange: (value: string) => void; children?: ReactNode; className?: string }>;
  TabsContent: ComponentType<{ value: string; children?: ReactNode; className?: string }>;
  TabsList: ComponentType<{ children?: ReactNode; className?: string }>;
  TabsTrigger: ComponentType<{ value: string; children?: ReactNode; className?: string }>;
  AppInput: ComponentType<ComponentProps<"input">>;
  SearchSelect: ComponentType<{
    value: string;
    onChange: (value: string) => void;
    options: { value: string; label: string }[];
    fallbackLabel?: string;
    ariaLabel?: string;
    placeholder?: string;
    disabled?: boolean;
    className?: string;
  }>;
  ToggleGroup03: ComponentType<{ ariaLabel: string; options: readonly { value: string; label: ReactNode }[]; value: string; onValueChange: (value: string) => void }>;
  Dialog: ComponentType<BaseDialog.Root.Props>;
  DialogContent: ComponentType<BaseDialog.Popup.Props & { size?: "sm" | "md" | "lg" | "wide"; layout?: "scrollable"; showCloseButton?: boolean; overlayClassName?: string }>;
  DialogDescription: ComponentType<BaseDialog.Description.Props>;
  DialogFooter: ComponentType<ComponentProps<"div">>;
  DialogHeader: ComponentType<ComponentProps<"div">>;
  DialogTitle: ComponentType<BaseDialog.Title.Props>;
  PanelSectionHeader: ComponentType<{ title: string; children?: ReactNode }>;
  SessionTypeBadge: ComponentType<{ type?: string | null; label?: string }>;
  SetupRangeBar: ComponentType<{ min: number; max: number; median: number; values: number[]; selected?: number | null; unit?: string; showMedianLabel?: boolean }>;
  SectorTimes: ComponentType<{ sectors: LiveSectorData | null }>;
  F1SetupModal: ComponentType<{ setup: F1CarSetup; onClose: () => void }>;
  ChatPanel: ComponentType<SetupsChatPanelProps>;
  AnalyseTrackPanel: ComponentType<AnalyseTrackPanelProps>;
  DEFAULT_TRACK_OVERLAYS: TrackOverlays;

  getLocale: () => string;
  formatLapTime: (seconds: number) => string;
  isPitLine: (value: unknown) => value is PitLine;
  syncCanvasSize: (canvas: HTMLCanvasElement, width: number, height: number, dpr: number, setStyle?: boolean) => void;
  useLocalStorage: <T>(key: string, defaultValue: T) => [T, React.Dispatch<React.SetStateAction<T>>];
  useRequiredGameId: () => GameId;
  useUiStore: <T>(selector: (state: { uiLocale: string }) => T) => T;
  useTelemetryStore: <T>(selector: (state: SetupsTelemetryState) => T) => T;
  useSettings: () => { displaySettings: { unit: "metric" | "imperial" } };
  useUnits: (gameId?: GameId) => SetupsUnits;

  fetchCars: (gameId: GameId) => Promise<TuneFormCar[]>;
  fetchAccCars: () => Promise<{ id: number; name: string; class?: string }[]>;
  fetchAcEvoCars: () => Promise<GameCarOption[]>;
  fetchTuneUsage: (id: number) => Promise<TuneUsage>;
  useExperimentRun: () => Query<ExperimentRunView | null>;
  useStartExperimentRun: () => Mutation<ExperimentRunView, StartExperimentRunInput>;
  useConfirmExperimentRunSetup: () => Mutation<ExperimentRunView, { runId: number; versionId: number }>;
  useResumeExperimentRun: () => Mutation<ExperimentRunView, number>;
  useEndExperimentRun: () => Mutation<ExperimentRunView, number>;
  useAssignExperimentRunLaps: () => Mutation<ExperimentRunView, { runId: number; versionId: number; lapIds: number[] }>;
  useRestoreSetup: () => Mutation<{ path: string }, { experimentId: number; versionId: number }>;
  useSetExperimentTrack: () => Mutation<void, { experimentId: number; trackId: string }>;
  useSaveSetupVersion: () => Mutation<ExperimentVersion, { experimentId: number; setupPath: string; parentVersionId: number }>;

  useLaps: () => Query<LapMeta[]>;
  useSetLapExcluded: () => Mutation<unknown, { lapId: number; excluded: boolean; experimentId?: number | null }>;
  useLapIssues: (lapId: number | null) => Query<TuneIssue[]>;
  useLapInsights: (lapId: number | null) => Query<LapInsight[]>;
  useAlignedTelemetry: (lapIds: readonly number[], request: AlignedTelemetryRequest | null) => Query<AlignedLapSet & { lapIds: number[] }>;
  useResolveNames: (trackIds: string[], carIds: string[]) => Query<{ trackNames: Record<string, string>; carNames: Record<string, string> }>;
  useAccCarName: () => (model: string | null | undefined) => string | null | undefined;
  useTracks: () => Query<TrackInfo[]>;
  useTracksForGame: (gameId: GameId | null) => Query<{ id: string; name: string; variant?: string }[]>;
  useTrackOutline: (trackId: string | undefined, gameId?: GameId | null) => Query<TrackOutlineData | null>;
  useTrackBoundaries: (trackId: string | undefined, gameId?: GameId | null) => Query<TrackMapBoundaries | null>;
  useTrackCorners: (trackId: string | undefined, gameId?: GameId | null) => Query<TrackCorner[]>;
  useTrackSectorBoundaries: (trackId: string | undefined, gameId?: GameId | null) => Query<{ s1End: number; s2End: number } | null>;

  useExperiments: (gameId: ExperimentGameId) => Query<Experiment[]>;
  useExperiment: (id: number | null | undefined) => Query<Experiment>;
  useCreateExperiment: () => Mutation<Experiment, CreateExperimentInput>;
  useSetExperimentFocus: () => Mutation<{ experiment: Experiment; event: ExperimentFocusEvent | null; changed: boolean }, { id: number; focus: ExperimentFocus; note?: string | null }>;
  useExperimentFocusHistory: (id: number | null | undefined) => Query<ExperimentFocusEvent[]>;
  useExperimentVersions: (id: number | null | undefined) => Query<ExperimentVersion[]>;
  useDeletedExperimentVersions: (id: number | null | undefined, enabled: boolean) => Query<ExperimentVersion[]>;
  useExperimentArmComparison: (sessionId: number | null | undefined, a: number | null | undefined, b: number | null | undefined, metric?: "lapTimeSec") => Query<ExperimentArmComparison>;
  useLineSpread: (sessionId: number | null | undefined) => Query<LineSpreadTrace>;
  useExperimentLapMetrics: (id: number | null | undefined) => Query<ExperimentLapMetric[]>;
  useExperimentHistory: (id: number | null | undefined) => Query<ExperimentActionRow[]>;
  useImportableLaps: (sessionId: number | null | undefined) => Query<ImportableLap[]>;
  useImportLaps: () => Mutation<{ importedIds: number[] }, { sessionId: number; lapIds: number[]; experimentVersionId?: number | null }>;
  useSetTestNote: () => Mutation<unknown, { sessionId: number; versionId: number; driverComment: string | null }>;
  useSetHead: () => Mutation<{ ok: true; headVersionId: number; label: string }, { sessionId: number; versionId: number }>;
  useCaptureSetup: () => Mutation<ExperimentVersion, number>;
  useAddBase: () => Mutation<ExperimentVersion, { sessionId: number; setupPath: string; label?: string; setHead?: boolean }>;
  useDeleteVersion: () => Mutation<unknown, { sessionId: number; versionId: number }>;
  useRestoreVersion: () => Mutation<unknown, { sessionId: number; versionId: number }>;
  useUndo: () => Mutation<{ ok: boolean; undone: boolean; kind?: string; warning?: string }, { sessionId: number }>;

  useUserTunes: (gameId?: GameId) => Query<unknown[]>;
  useCatalogTunes: () => Query<CatalogTune[]>;
  useCloneCatalogTune: () => Mutation<unknown, string>;
  useCreateTune: () => Mutation<unknown, unknown>;
  useDeleteTune: () => Mutation<void, { id: number; confirmInUse?: boolean }>;
  useDuplicateTune: () => Mutation<unknown, number>;
  useRefreshCommunityTunes: () => Mutation<{ synced: boolean; count: number; version: string | null }, void>;
  useSetupFiles: (gameId: "acc" | "ac-evo" | null) => Query<SetupFilesResult>;
  useSetupFileContent: (gameId: "acc" | "ac-evo" | null, path: string | null) => Query<SetupFileContentResult>;
  useInspectCarSetup: () => Mutation<InspectedCarSetup, string>;
  usePlaceSetup: () => Mutation<{ absolutePath: string; carModel: string; trackName: string; fileName: string; placed: boolean }, PlaceSetupInput>;
  useImportTuneFile: () => Mutation<unknown, ImportTuneFileInput>;
}
