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
  trackId: string | null;
  gameId: string;
}

export interface ChatRow {
  threadId: string;
  type: "analyse" | "compare" | "tune";
  /** First message the driver typed, shortened; null when they typed no text. */
  question: string | null;
  /** Every lap of the chat, also deleted ones; empty for an experiment. */
  lapIds: number[];
  /** The laps of `lapIds` that still exist, in the same order. */
  laps: ChatLapSummary[];
  /** Present for type === "tune". */
  tune?: TuneSummary;
  trackName: string;
  createdAt: string;
  updatedAt: string;
}
