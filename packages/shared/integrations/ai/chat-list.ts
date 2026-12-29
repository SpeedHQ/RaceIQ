import type { ProcessingMetadata } from "../../racing/sessions/types";

export interface ChatLapSummary {
  id: number;
  sessionId: number;
  lapNumber: number;
  lapTime: number;
  isValid: boolean;
  carName: string;
  trackName: string;
  carId: string;
  trackId: string;
  gameId: string;
  processing: ProcessingMetadata;
}

/** Setup-engineer (experiment) chat, keyed by session rather than laps. */
interface TuneSummary {
  id: number;
  seq: number;
  name: string;
  carName: string;
  gameId: string;
}

export interface ChatRow {
  threadId: string;
  type: "analyse" | "compare" | "tune";
  laps: ChatLapSummary[];
  /** Present for type === "tune". */
  tune?: TuneSummary;
  trackName: string;
  createdAt: string;
  updatedAt: string;
}
