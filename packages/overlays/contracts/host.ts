import type { ComponentProps, ComponentType, ReactElement, ReactNode } from "react";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import type { Button as BaseButton } from "@base-ui/react/button";
import type { Dialog as BaseDialog } from "@base-ui/react/dialog";
import type { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { WheelState } from "@raceiq/analysis-core/racing/analysis/laps/physics/vehicle";
import type { CarDamage } from "@raceiq/frontend-pure/car-damage";
import type { LiveTelemetryView } from "@raceiq/frontend-pure/live-telemetry-view";
import type { GameId } from "@raceiq/shared/games/ids";
import type { FuelCalculatorBaseline } from "@raceiq/shared/racing/fuel-calculator";
import type { LivePitData, LiveSectorData } from "@raceiq/shared/racing/live/types";
import type { LapMeta, SessionMeta, SessionRecap } from "@raceiq/shared/racing/sessions/types";
import type { LiveTelemetryFrameMessageV1, LiveTelemetrySchemaMessageV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveGapTrendData } from "@raceiq/shared/telemetry/live/gap-trend";
import type { TireTemperatureReading } from "@raceiq/scene-3d/tire-temperature-profile";
import type { TireState } from "@raceiq/scene-3d/vehicle-dynamics";
import type { OverlayHostStatus, OverlayLayoutV1, TrackMapZoom } from "./layout";
import type { OverlayPresetList, OverlayPresetV1 } from "./presets";
import type { OverlaysMessages } from "./messages";

/**
 * Response of a Hono RPC client call. Discriminated on `ok` like Hono's typed
 * client so `if (!response.ok)` narrows to the success body.
 */
export type RpcResponse<T> =
  | { ok: true; status: number; statusText: string; json(): Promise<T>; text(): Promise<string> }
  | { ok: false; status: number; statusText: string; json(): Promise<unknown>; text(): Promise<string> };

/** Slice of the app's typed Hono RPC client that the overlay UI calls. The host assigns its real client, so the compiler checks it against the server routes. */
export interface OverlaysRpcClient {
  api: {
    overlays: {
      layout: {
        $get(): Promise<RpcResponse<OverlayLayoutV1>>;
        $put(args: { json: OverlayLayoutV1 }): Promise<RpcResponse<OverlayLayoutV1>>;
      };
      presets: {
        $get(args: Record<string, never>, options: { headers: Record<string, string> }): Promise<RpcResponse<OverlayPresetList>>;
        ":id": {
          $put(args: { param: { id: string }; json: { name: string; layout: OverlayLayoutV1 } }, options: { headers: Record<string, string> }): Promise<RpcResponse<OverlayPresetV1>>;
          $delete(args: { param: { id: string } }, options: { headers: Record<string, string> }): Promise<RpcResponse<unknown>>;
        };
      };
      host: {
        $get(): Promise<RpcResponse<OverlayHostStatus>>;
        start: { $post(): Promise<RpcResponse<OverlayHostStatus>> };
        stop: { $post(): Promise<RpcResponse<OverlayHostStatus>> };
        editing: { $post(args: { json: { editing: boolean } }): Promise<RpcResponse<OverlayHostStatus>> };
        "hide-hotkey": {
          $put(args: { json: { hotkey: string } }): Promise<RpcResponse<OverlayHostStatus>>;
          suspend: { $post(args: { json: { suspended: boolean } }): Promise<unknown> };
        };
      };
      menu: { $post(args: { json: { open: boolean } }): Promise<unknown> };
    };
  };
}

export type OverlaysResponseError = Error & { status?: number; code?: string };
export type OverlaysErrorResponse = Pick<Response, "status" | "statusText" | "text">;

export interface OverlaysQueryResult<T> {
  data: T | undefined;
  isLoading: boolean;
  isFetching: boolean;
}

/** Slice of the live telemetry store the overlay widgets select from. */
export interface OverlaysTelemetryState {
  connected: boolean;
  telemetrySchema: LiveTelemetrySchemaMessageV1 | null;
  telemetryFrame: LiveTelemetryFrameMessageV1 | null;
  telemetryView: LiveTelemetryView | null;
  pit: LivePitData | null;
  serverStatus: { currentSession?: { trackId?: string | undefined } | null } | null;
  sessionLaps: LapMeta[];
}

export type OverlaysButtonProps = BaseButton.Props & {
  variant?: "default" | "destructive" | "app-outline" | "app-primary" | "app-ghost" | "selected-toggle";
  size?: "sm" | "app-sm" | "icon-sm";
};
export type OverlaysTabsProps = Omit<BaseTabs.Root.Props, "value" | "defaultValue" | "onValueChange"> & {
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string, eventDetails: BaseTabs.Root.ChangeEventDetails) => void;
};
export type OverlaysTabsListProps = BaseTabs.List.Props & { variant?: "default" | "pills" | "underline" };
export type OverlaysTabsTriggerProps = Omit<BaseTabs.Tab.Props, "value"> & { value: string; variant?: "default" | "pills" | "underline" };
export type OverlaysTabsContentProps = Omit<BaseTabs.Panel.Props, "value"> & { value: string };

export interface OverlaysMenuItem {
  key: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  title?: string;
  className?: string;
  onClick: () => void;
}

export interface OverlaysWheelCardProps {
  label: string;
  temperatureReadings: TireTemperatureReading[];
  carcassBands: readonly [number | null, number | null, number | null];
  wear: number;
  tireStatus: TireState | null;
  outerSide: "left" | "right";
  wheelState: WheelState;
  steerAngle: number;
  thresholds: { cold: number; warm: number; hot: number };
  tempFn: (f: number) => number;
  tempUnit: string;
  onRumble: boolean;
  puddleDepth: number;
  brakeTemp?: number;
  showWheelState: boolean;
  tempCaption: string;
  healthCaption: string;
  healthAvailable: boolean;
  readable?: boolean;
}

export interface OverlaysRaceInfoProps {
  view: LiveTelemetryView;
  sectors: LiveSectorData | null;
  trackName: string | undefined;
  carName: string | undefined;
  totalLaps?: number;
  sessionType?: string;
  showTrackMap?: boolean;
  showSectors?: boolean;
}

export interface OverlaysSessionsOptions {
  allGames?: boolean;
  gameId?: GameId | null;
  pollMs?: number;
}

export interface OverlaysSampleData {
  fakeF1SemanticFixture: { schema: LiveTelemetrySchemaMessageV1; frame: LiveTelemetryFrameMessageV1; view: LiveTelemetryView };
  fakeGapTrend: LiveGapTrendData;
  fakePit: LivePitData;
  fakeSectors: LiveSectorData;
  fakeSessionLaps: LapMeta[];
}

export interface OverlaysMutation<TVars> {
  mutate: (vars: TVars) => void;
  isPending: boolean;
  error: (Error & { code?: string }) | null;
  reset: () => void;
}

/** App-owned services, controls and sample data the overlay UI is composed with. */
export interface OverlaysHost {
  m: OverlaysMessages;
  client: OverlaysRpcClient;
  errorFromResponse: (response: OverlaysErrorResponse) => Promise<OverlaysResponseError>;
  fetchFuelBaseline: (gameId: string) => Promise<FuelCalculatorBaseline>;
  playTone: (frequencyHz: number, durationS: number) => void;
  formatLapTime: (seconds: number) => string;
  sampleData: OverlaysSampleData;

  Button: ComponentType<OverlaysButtonProps>;
  Input: ComponentType<ComponentProps<"input">>;
  Switch: ComponentType<{ checked?: boolean; onCheckedChange?: (checked: boolean) => void; disabled?: boolean; "aria-label"?: string }>;
  Tabs: ComponentType<OverlaysTabsProps>;
  TabsList: ComponentType<OverlaysTabsListProps>;
  TabsTrigger: ComponentType<OverlaysTabsTriggerProps>;
  TabsContent: ComponentType<OverlaysTabsContentProps>;
  Dialog: ComponentType<BaseDialog.Root.Props>;
  DialogContent: ComponentType<BaseDialog.Popup.Props>;
  DialogDescription: ComponentType<BaseDialog.Description.Props>;
  DialogFooter: ComponentType<ComponentProps<"div">>;
  DialogHeader: ComponentType<ComponentProps<"div">>;
  DialogTitle: ComponentType<BaseDialog.Title.Props>;
  ContextMenu: ComponentType<{ trigger: ReactElement; items: OverlaysMenuItem[]; footer?: ReactNode }>;
  RaceInfo: ComponentType<OverlaysRaceInfoProps>;
  CarDamageDiagram: ComponentType<{ damage: CarDamage; className?: string }>;
  WheelCard: ComponentType<OverlaysWheelCardProps>;
  LiveTrackMap: ComponentType<{ view: LiveTelemetryView | null; gapTrend?: LiveGapTrendData | null; embedded?: boolean; zoom?: TrackMapZoom; zoomLevel?: number }>;
  LapTimeChart: ComponentType<{ sessionLaps: LapMeta[]; height?: number; yTicks?: number; maxLaps?: number }>;
  WeatherIcon: ComponentType<{ weather: number | undefined }>;

  useTelemetryStore: <T>(selector: (state: OverlaysTelemetryState) => T) => T;
  useGameStore: <T>(selector: (state: { gameId: GameId | null }) => T) => T;
  useGameId: () => GameId | null;
  useSettings: () => { displaySettings: { unit: "metric" | "imperial"; radioProximityRadarSensitivity?: number; radioProximityBeepMaxFrequencyHz?: number; experimentWidgetOfferDismissed?: boolean }; settingsLoaded: boolean };
  useSaveSettings: () => { mutate: (patch: Record<string, unknown>) => void };
  useCarName: (carId: string | undefined) => OverlaysQueryResult<string>;
  useTrackName: (trackId: string | undefined) => OverlaysQueryResult<string>;
  useTrackBoundaries: (trackId: string | undefined, gameId?: GameId | null) => OverlaysQueryResult<unknown>;
  useTrackOutline: (trackId: string | undefined, gameId?: GameId | null) => OverlaysQueryResult<unknown>;
  useSessions: (options?: OverlaysSessionsOptions) => OverlaysQueryResult<SessionMeta[]>;
  useExperimentRun: () => OverlaysQueryResult<ExperimentRunView | null>;
  useConfirmExperimentRunSetup: () => OverlaysMutation<{ runId: number; versionId: number }>;
  useResumeExperimentRun: () => OverlaysMutation<number>;
  useEndExperimentRun: () => OverlaysMutation<number>;
  useSessionRecap: (sessionId: number | null | undefined, gameId: GameId | null | undefined) => OverlaysQueryResult<SessionRecap>;
}
