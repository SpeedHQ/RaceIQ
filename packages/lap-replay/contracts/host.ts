import type { ComponentType } from "react";
import type { useUnits } from "@raceiq/client-platform/hooks/useUnits";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { SemanticAnalysisFrame } from "@raceiq/scene-3d/semantic-frame";
import type { CarModelEnrichment } from "@raceiq/scene-3d/model-types";
import type { TrackBoundaries, Point } from "@raceiq/shared/racing/tracks/track-info";

export type TrackMapBoundaries = TrackBoundaries & { centerLine: Point[]; raceLine?: Point[] | null; generatedRaceLine?: Point[] | null; raceLineSource?: "game" | "generated" | null; additionalSections?: { leftEdge: Point[]; rightEdge: Point[] }[]; vertexHeightsM?: number[] | null };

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
  units: ReturnType<typeof useUnits>;
  wearRate: { FL: number; FR: number; RL: number; RR: number } | null;
  estimatedSlipAngles?: readonly [number | null, number | null, number | null, number | null];
  angleDisclosure?: string;
}
interface ReplayComparisonAiProps {
  lapA: { id: number; label: string; lapTime: number };
  lapB: { id: number; label: string; lapTime: number };
  panelOpen?: boolean;
  headerTarget?: HTMLDivElement | null;
  segments?: { name: string; startFrac: number; endFrac: number }[];
  onJumpToFrac?: (fraction: number) => void;
  keyTerms?: string[];
}
interface ReplayTimeLossProps {
  gameId: GameId;
  lap: LapMeta;
  /** Lap to compare with; null picks the fastest other valid lap of the session. */
  reference: LapMeta | null;
  playback: { getTime: () => number | null; subscribe: (listener: () => void) => () => void; seek: (time: number) => void };
}
/** Analyse and Compare parts that stay in the app and are composed into the replay. */
export interface ReplayHost {
  DataContent: ComponentType<ReplayDataProps>;
  CompareAiPanel: ComponentType<ReplayComparisonAiProps>;
  TimeLossPanel: ComponentType<ReplayTimeLossProps>;
  /** Whether the driver can add, change and reorder the pages beside the replay. */
  customPages: boolean;
}
