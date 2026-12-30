import type { ComponentType } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";

export type { SessionsActivity, SessionsTab, SessionsView } from "../contracts/search";
export type SetupImport = ComponentType<{ file: File; onClose: () => void }>;
/** The stints of the selected event; the app supplies it, because the strategy package depends on this one. */
export type StintTable = ComponentType<{ gameId: GameId | null; sources: readonly { sessionId: number; label?: string }[]; className?: string }>;
export type LapSortKey = "lap" | "time" | "notes" | number;
export type SortKey = "date" | "track" | "laps" | "best" | "result";
export type SortDir = "asc" | "desc";


export type SessionLapTableProps = {
  session: SessionMeta;
  laps: LapMeta[];
  sectorCount: number;
  lapSortKey: LapSortKey;
  lapSortDir: SortDir;
  toggleLapSort: (key: LapSortKey) => void;
  selectedLaps: Set<number>;
  toggleLapSelection: (id: number) => void;
};

export type SessionSelectionEvent = {
  stopPropagation: () => void;
};
