import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";

import { parseLapTime } from "@raceiq/frontend-pure/parse-lap-time";
import type { TuneLapStats } from "@raceiq/shared/racing/tuning/types";
import type { TuneRow } from "./types";
import type { CatalogTune } from "../../../contracts";

export interface RawUserTune {
  id: number;
  name: string;
  author: string;
  category: string;
  carId: string;
  trackId: string | null;
  description: string;
  settings: unknown;
  bestLapTime: number | null;
  lapStats: TuneLapStats;
}

const NO_LAPS: TuneLapStats = { lapCount: 0, tracks: [] };

function lapFields(description: string) {
  const p = parseLapTime(description);
  return {
    lapTimeSec: p?.seconds ?? null,
    lapTimeRaw: p?.raw ?? null,
    lapTimeTrack: p?.track ?? null,
  };
}

export function buildRows(catalog: CatalogTune[], userTunes: RawUserTune[]): TuneRow[] {
  const cat: TuneRow[] = catalog.map((t) => ({
    key: `community:${t.id}`,
    id: t.id,
    dbId: null,
    name: t.name,
    author: t.author,
    source: "community",
    category: t.category,
    carId: t.carId,
    trackId: t.trackId ?? null,
    description: t.description ?? "",
    settings: t.settings,
    lapStats: NO_LAPS,
    ...lapFields(t.description ?? ""),
  }));
  const usr: TuneRow[] = userTunes.map((t) => ({
    key: `user:${t.id}`,
    id: `user-${t.id}`,
    dbId: t.id,
    name: t.name,
    author: t.author || m.tune_me(),
    source: "user",
    category: t.category,
    carId: t.carId,
    trackId: t.trackId ?? null,
    description: t.description ?? "",
    settings: t.settings,
    lapStats: t.lapStats,
    lapTimeSec: t.bestLapTime != null && t.bestLapTime > 0 ? t.bestLapTime : null,
    lapTimeRaw: t.bestLapTime != null && t.bestLapTime > 0 ? formatLapTime(t.bestLapTime) : null,
    lapTimeTrack: null,
  }));
  return [...cat, ...usr];
}

/** Every track the rows name, including those their laps were driven on. */
export function rowTrackIds(rows: readonly TuneRow[]): string[] {
  return [...new Set(rows.flatMap((row) => [...(row.trackId == null ? [] : [row.trackId]), ...(row.lapStats?.tracks.map(({ trackId }) => trackId) ?? [])]))];
}
