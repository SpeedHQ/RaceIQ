import type { SessionOwnership } from "@raceiq/shared/racing/sessions/types";

export { validateSessionsSearch } from "./search";
export type { SessionsTab, SessionsSearch, SessionsView } from "./search";
export type SessionNames = { trackNames: Record<string, string>; carNames: Record<string, string> };
export interface IbtImportPreview {
  gameId: "iracing";
  fileName: string;
  fileSize: number;
  tickRate: number;
  recordCount: number;
  durationSeconds: number;
  sessionStartDate: string;
  trackId: string;
  trackName: string;
  carId: string;
  carName: string;
  carClassName: string;
  missingRaceIQVariables: string[];
  missingRequiredVariables: string[];
  drivingFrames: number;
  pitRoadFrames: number;
  lapTransitions: number;
  candidateLapCount: number;
  maxSpeedMph: number;
  firstDrivingRecord: number | null;
  lastDrivingRecord: number | null;
  canImport: boolean;
  reason: string | null;
}
export interface IbtImportPreviewModalProps {
  token: string | null;
  preview: IbtImportPreview;
  importing: boolean;
  ownership: SessionOwnership;
  onOwnershipChange: (value: SessionOwnership) => void;
  onImport: () => void;
  onClose: () => void;
}
