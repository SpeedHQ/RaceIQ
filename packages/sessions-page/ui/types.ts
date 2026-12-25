import type { ComponentType } from "react";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";

export type { SessionsActivity, SessionsTab, SessionsView } from "../contracts/search";
export type SetupImport = ComponentType<{ file: File; onClose: () => void }>;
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

export type SessionSelectionHandlers = {
  selectedSessions: Set<number>;
  toggleSessionSelection: (sessionId: number, event: SessionSelectionEvent) => void;
  selectedLaps: Set<number>;
  toggleLapSelection: (lapId: number) => void;
};
