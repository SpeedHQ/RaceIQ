import type { TuneLapStats } from "@raceiq/shared/racing/tuning/types";

type SourceKey = "community" | "user";

export interface TuneRow {
  key: string;
  id: string;
  dbId: number | null;
  name: string;
  author: string;
  source: SourceKey;
  category: string;
  carId: string;
  /** The catalog car whose picture is shown. Left out when `carId` is that id, null when there is none. */
  carImageId?: string | null;
  trackId: string | null;
  /** The catalog track whose outline is shown. Left out when `trackId` is that id, null when there is none. */
  outlineTrackId?: string | null;
  lapTimeSec: number | null;
  lapTimeRaw: string | null;
  lapTimeTrack: string | null;
  /** Your laps with this setup; null where the game's laps cannot name the setup they were driven with. */
  lapStats: TuneLapStats | null;
  description: string;
  /** Further facts shown under the name in the details. */
  facts?: string[];
  /** Why this setup cannot be read. It is listed, but has no settings and cannot be compared. */
  error?: string | null;
  settings: unknown;
}

export interface SourceTab {
  key: "all" | SourceKey;
  label: string;
}

export interface SetupSetting {
  label: string;
  value: string;
  unit?: string;
  /** Names the guide entry that explains this setting. */
  helpId?: string;
}

export interface SetupSettingGroup {
  title: string;
  rows: SetupSetting[];
}

/** Settings that are read from the server once a setup is selected or compared. */
export interface SettingsRequest {
  queryKey: readonly unknown[];
  queryFn: () => Promise<unknown>;
  toGroups: (data: unknown) => SetupSettingGroup[];
}

export type SettingsSource = (row: TuneRow) => SetupSettingGroup[] | SettingsRequest;
