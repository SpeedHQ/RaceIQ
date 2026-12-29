import type { PeriodKey } from "@raceiq/client-platform/hooks/dashboard";
import type { GameId } from "@raceiq/shared/games/ids";
import type { DashboardEntityTotal, DashboardRecentSession, DashboardResponse } from "@raceiq/shared/racing/sessions/dashboard";
import type { PitLine } from "@raceiq/shared/racing/tracks/track-info";
import type { ProcessingMetadata, SessionRecap } from "@raceiq/shared/racing/sessions/types";

export type TrackOutlineData =
  | {
      points?: { x: number; z: number }[];
      labels?: { text: string; x: number; z: number }[];
      recorded?: boolean;
      source?: string;
      pitLines?: PitLine[];
    }
  | { x: number; z: number }[]
  | null;

export type DashboardState = "loading" | "error" | "ready";

/** The newest session, whatever period is selected. */
export interface LatestActivity {
  session: DashboardRecentSession;
  trackName: string;
  carName: string;
  /** Undefined while loading, and always for a free-roam run. */
  recap: SessionRecap | undefined;
  recapState: DashboardState;
  outline: TrackOutlineData | undefined;
  /** Lap fractions where the recap's sectors start, when the layout is known. */
  sectorStarts: readonly number[] | null;
  carImageUrl: string | undefined;
  processing: ProcessingMetadata | undefined;
  processingLoading: boolean;
  /** Null until the session can be opened; a free-roam run has a replay only. */
  analysePath: string | null;
  replayPath: string | null;
}

export interface HomeDashboardProps {
  /** Null while loading or after an error. */
  response: DashboardResponse | null;
  state: DashboardState;
  period: PeriodKey;
  onPeriodChange: (period: PeriodKey) => void;
  imperial: boolean;
  latest: LatestActivity | null;
  trackName: (gameId: GameId, identity: string, route?: DashboardEntityTotal["route"]) => string;
  carName: (gameId: GameId, identity: string) => string;
  canOpenSession: (session: DashboardRecentSession) => boolean;
  onOpenSession: (session: DashboardRecentSession) => void;
  onRefreshProcessing: () => void;
}

export interface GameHomeProps extends HomeDashboardProps { gameId: GameId }
