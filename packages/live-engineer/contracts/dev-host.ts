import type { ComponentProps, ComponentType, ReactNode } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { DevPipelineEventWireV1, OpponentSourceStatusV1 } from "@raceiq/shared/telemetry/live/contracts";
import type { LiveEngineerQueueSnapshotV1 } from "@raceiq/live-engineer-core/contracts/engineer-contracts";
import type { LiveEngineerReplayFrameV1 } from "@raceiq/live-engineer-core/contracts/engineer-replay-contracts";

export type DevButtonVariant = "plain" | "outline" | "app-primary" | "app-outline" | "selected-toggle";
export type DevButtonSize = "content" | "app-md" | "app-sm" | "icon-sm";
export type DevBadgeVariant = "neutral" | "info" | "success" | "warning" | "danger";
export type DevBadgeSize = "compact" | "default";
export type DevTabsVariant = "default" | "pills" | "underline";

export interface DevSearchSelectOption {
  value: string;
  label: string;
  group?: string;
  disabled?: boolean;
  badge?: string;
}

export interface DevSearchSelectProps {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: DevSearchSelectOption[];
  placeholder?: string;
  ariaLabel?: string;
  disabled?: boolean;
  className?: string;
}

export interface DevTrackPoint {
  x: number;
  z: number;
}

export interface DevTrackMapProps {
  gameId?: GameId;
  telemetry: SemanticAnalysisFrame[];
  cursorIdx: number;
  outline: DevTrackPoint[] | null;
  boundaries: null;
  sectors: null;
  segments: null;
  rotateWithCar: boolean;
  showTrace?: boolean;
}

export type DevUnits = object;
export type DevCompetitor = object;
export type DevCarDamage = object;

export interface DevAnalyseDataProps {
  currentFrame: SemanticAnalysisFrame | null;
  packetNumber: number;
  startFuel: number | undefined;
  gameId: GameId;
  units: DevUnits;
  wearRate: null;
}

export interface DevAccOpponentStandingsProps {
  competitors: readonly DevCompetitor[];
  playerCarIndex?: number;
  opponentSource: OpponentSourceStatusV1 | null | undefined;
}

export interface DevEventStream {
  subscribed: boolean;
  wanted: boolean;
  paused: boolean;
  events: readonly DevPipelineEventWireV1[];
  queue: LiveEngineerQueueSnapshotV1 | null;
  setWanted: (wanted: boolean) => void;
  togglePause: () => void;
  clear: () => void;
}

export interface LiveEngineerDevHost {
  Button: ComponentType<ComponentProps<"button"> & { variant?: DevButtonVariant; size?: DevButtonSize }>;
  Badge: ComponentType<ComponentProps<"span"> & { variant?: DevBadgeVariant; size?: DevBadgeSize }>;
  Card: ComponentType<ComponentProps<"div"> & { size?: "default" | "sm" }>;
  CardAction: ComponentType<ComponentProps<"div">>;
  CardContent: ComponentType<ComponentProps<"div">>;
  CardDescription: ComponentType<ComponentProps<"div">>;
  CardHeader: ComponentType<ComponentProps<"div">>;
  CardTitle: ComponentType<ComponentProps<"div">>;
  SearchSelect: ComponentType<DevSearchSelectProps>;
  Tabs: ComponentType<{ value?: string | null; defaultValue?: string | null; onValueChange?: (value: string) => void; className?: string; children?: ReactNode }>;
  TabsList: ComponentType<ComponentProps<"div"> & { variant?: DevTabsVariant }>;
  TabsTrigger: ComponentType<ComponentProps<"button"> & { value: string; variant?: DevTabsVariant }>;
  TabsContent: ComponentType<ComponentProps<"div"> & { value: string }>;
  AnalyseTrackMap: ComponentType<DevTrackMapProps>;
  AnalyseDataContent: ComponentType<DevAnalyseDataProps>;
  F1CarDamageSection: ComponentType<{ damage: DevCarDamage }>;
  AccOpponentStandings: ComponentType<DevAccOpponentStandingsProps>;
  normalizeAccCompetitors: (frame: LiveEngineerReplayFrameV1) => readonly DevCompetitor[];
  useUnits: () => DevUnits;
  useDevEventStream: () => DevEventStream;
  authenticatedFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}
