export type SourceKey = "community" | "user";

export interface TuneRow {
  key: string;
  id: string;
  dbId: number | null;
  name: string;
  author: string;
  source: SourceKey;
  category: string;
  carId: string;
  trackId: string | null;
  lapTimeSec: number | null;
  lapTimeRaw: string | null;
  lapTimeTrack: string | null;
  description: string;
  sessionType?: string | null;
  settings: unknown;
  /** Unit system the stored settings values are denominated in. */
  unitSystem?: "metric" | "imperial";
}

export interface SourceTab {
  key: "all" | SourceKey;
  label: string;
}
