import type { OpponentLapReference, OpponentSemanticLapTelemetry } from "./opponents";
import type { ComponentType, Dispatch, SetStateAction } from "react";
import type { Button as BaseButton } from "@base-ui/react/button";
import type { Tabs as BaseTabs } from "@base-ui/react/tabs";
import type { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { CarModelEnrichment } from "@raceiq/scene-3d/model-types";
import type { TrackBoundaries, Point } from "@raceiq/tracks-catalogue/contracts";
import type { LapRacingLineComparison, PersonalRacingLine } from "@raceiq/shared/racing/tracks/racing-line-contract";
import type { SemanticLapTelemetry } from "./replay";
import type { ReplayMessages } from "./messages";
type OpponentReference = Extract<OpponentLapReference, { kind: "opponent" }>;

export type TrackMapBoundaries = TrackBoundaries & { centerLine: Point[]; raceLine?: Point[] | null; generatedRaceLine?: Point[] | null; raceLineSource?: "game" | "generated" | null; additionalSections?: { leftEdge: Point[]; rightEdge: Point[] }[]; vertexHeightsM?: number[] | null };
export type { Point } from "@raceiq/tracks-catalogue/contracts";
export interface ReplayLineSpread { fracs: number[]; spreadM: number[]; consistencyScore: number; overallSpreadM: number; lapCount: number }
export interface ReplayUnits { speed: (value: number) => number; speedLabel: string; distance: (metres: number) => number; distanceLabel: string; temp: (value: number) => number; tempLabel: string; temperatureUnit: "C" | "F" }
export interface ReplayModelResources {
  loadCarModelConfigs: () => Promise<void>;
  resolveCarModelSelection: (gameId: GameId, carId: string | undefined) => { model: CarModelEnrichment & { hasModel: boolean }; label: "exact" | "generic" };
}

export interface ReplaySceneAuthEffects {
  csrfToken?: string | null;
  unauthorized?: true;
}
export interface ReplayDataProps {
  currentFrame: SemanticAnalysisFrame | null;
  packetNumber: number;
  startFuel: number | undefined;
  gameId: GameId;
  wearRate: { FL: number; FR: number; RL: number; RR: number } | null;
  estimatedSlipAngles?: readonly [number | null, number | null, number | null, number | null];
  angleDisclosure?: string;
}
export interface ReplayComparisonAiProps {
  lapA: { id: number; label: string; lapTime: number };
  lapB: { id: number; label: string; lapTime: number };
  panelOpen?: boolean;
  headerTarget?: HTMLDivElement | null;
  segments?: { name: string; startFrac: number; endFrac: number }[];
  onJumpToFrac?: (fraction: number) => void;
}
/** Desktop right-panel arrangement. Mobile view keeps its own browser-local tab order. */
export interface ReplayPanelLayout {
  widths: Record<string, number>;
  railWidth: number | null;
  railPanels?: string[];
  order?: string[];
  /** Panels sharing one column, top to bottom. */
  stacks?: string[][];
  /** Relative heights of stacked panels within their column. */
  heights?: Record<string, number>;
}
export type ReplayButtonProps = BaseButton.Props & { variant?: "plain" | "app-outline" | "app-ghost"; size?: "content" | "icon-xs" };
export type ReplayTabsProps = Omit<BaseTabs.Root.Props, "value" | "defaultValue" | "onValueChange"> & {
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (value: string, details: BaseTabs.Root.ChangeEventDetails) => void;
};
export type ReplayTabsListProps = BaseTabs.List.Props & { variant?: "default" | "pills" | "underline" };
export type ReplayTabsTriggerProps = Omit<BaseTabs.Tab.Props, "value"> & { value: string; variant?: "default" | "pills" | "underline" };
export type ReplayTabsContentProps = Omit<BaseTabs.Panel.Props, "value"> & { value: string };
export interface ReplayHost {
  m: ReplayMessages;
  Button: ComponentType<ReplayButtonProps>;
  Tabs: ComponentType<ReplayTabsProps>;
  TabsList: ComponentType<ReplayTabsListProps>;
  TabsTrigger: ComponentType<ReplayTabsTriggerProps>;
  TabsContent: ComponentType<ReplayTabsContentProps>;
  Tooltip: ComponentType<BaseTooltip.Root.Props>;
  TooltipTrigger: ComponentType<BaseTooltip.Trigger.Props>;
  TooltipProvider: ComponentType<BaseTooltip.Provider.Props>;
  TooltipContent: ComponentType<BaseTooltip.Popup.Props & Pick<BaseTooltip.Positioner.Props, "align" | "alignOffset" | "side" | "sideOffset">>;
  LoadingIndicator: ComponentType<{ label: string }>;
  TireDiagram: ComponentType<{ frame: SemanticAnalysisFrame; gameId: GameId; readable?: boolean; estimatedSlipAngles?: readonly [number | null, number | null, number | null, number | null] }>;
  SteeringWheel: ComponentType<{ steer: number; size?: number }>;
  DataContent: ComponentType<ReplayDataProps>;
  CompareAiPanel: ComponentType<ReplayComparisonAiProps>;
  useSettings: () => { displaySettings: { renderFpsCap: number } };
  useUnits: (gameId?: GameId) => ReplayUnits;
  useTirePressureOptimal: (gameId: GameId, carId: string | undefined, enabled: boolean) => { min: number; max: number } | undefined;
  useLocalStorage: <T>(key: string, fallback: T) => [T, Dispatch<SetStateAction<T>>];
  /** Persists desktop panel layouts outside the browser so they survive storage resets and new origins. */
  usePanelLayout: (key: string) => { layout: ReplayPanelLayout | undefined; loaded: boolean; save: (layout: ReplayPanelLayout) => void };
  useLapSemanticTelemetry: (id: number | null, sessionId?: number, motionOnly?: boolean) => { data: SemanticLapTelemetry | undefined; error: Error | null; refetch: () => Promise<unknown> };
  useOpponentLapSemanticTelemetry: (reference: OpponentReference | null) => { data: OpponentSemanticLapTelemetry | undefined; error: Error | null; refetch: () => Promise<unknown> };
  useCompareLineSpread: (gameId: GameId, lapIds: readonly number[]) => { data: ReplayLineSpread | null | undefined };
  /** `routeId` selects one route of an AC EVO free-roam map, whose runs share the map's track id. */
  useTrackBoundaries: (id: string | undefined, gameId?: GameId, routeId?: string) => { data: unknown };
  usePersonalRacingLine: (gameId: GameId, trackId: string | undefined, carId: string | undefined) => { data: PersonalRacingLine | undefined; isError: boolean };
  useLapRacingLine: (gameId: GameId, lapId: number | undefined, personalLapSetHash?: string) => { data: LapRacingLineComparison | undefined; isError: boolean };
  spectateWorker: {
    create: () => Worker;
    requestScenery: (path: string, init?: RequestInit) => Promise<Response>;
    onAuthResponse: (effects: ReplaySceneAuthEffects) => void;
  };
  getLocale: () => string;
  formatLapTime: (seconds: number) => string;
  syncCanvasSize: (canvas: HTMLCanvasElement, width: number, height: number, requestedDpr?: number, setStyle?: boolean, maxDpr?: number, maxPixelArea?: number) => void;
  models: ReplayModelResources;
}
