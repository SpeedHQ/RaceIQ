import type { ProcessingMetadata } from "@raceiq/shared/racing/sessions/types";
import type { LapClassification } from "@raceiq/shared/racing/lap-classification";
export interface TrackLap {
  processing: ProcessingMetadata;
  lapId: number;
  lapNumber: number;
  lapTime: number;
  carId: string;
  carName: string;
  carClass: string;
  pi: number;
  createdAt?: string;
  sessionId?: number | null;
  sectorTimes?: number[] | null;
  /** Game-defined splits when they differ from the three RaceIQ sectors (iRacing). */
  nativeSectorTimes?: number[] | null;
  isValid?: boolean;
  classification: LapClassification | null;
  invalidReason?: string | null;
  division?: string | null;
  notes?: string | null;
  /** The game's own compound name; null when the game reports none or the lap is not derived yet. */
  tyreCompound?: string | null;
}

export type TrackLapSortKey = "car" | "class" | "type" | "lap" | "time" | "date" | "notes" | number;

export type TrackLapSessionType = "race" | "quali";
