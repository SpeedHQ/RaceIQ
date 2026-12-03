import { formatLapTime } from "@/lib/format";

import { m } from "@/paraglide/messages";
import type { CatalogTune } from "@/data/tune-catalog";
import { parseLapTime } from "@raceiq/frontend-pure/parse-lap-time";
import type { TuneRow } from "./types";

export interface RawUserTune {
  id: number;
  name: string;
  author: string;
  category: string;
  carId: string;
  trackId: string | null;
  description: string;
  settings: unknown;
  unitSystem?: string;
  bestLapTime: number | null;
}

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
    // Community tunes ship with no unit metadata and are imperial-denominated.
    unitSystem: "imperial",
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
    unitSystem: t.unitSystem === "imperial" || t.unitSystem === "metric" ? t.unitSystem : undefined,
    lapTimeSec: t.bestLapTime != null && t.bestLapTime > 0 ? t.bestLapTime : null,
    lapTimeRaw: t.bestLapTime != null && t.bestLapTime > 0 ? formatLapTime(t.bestLapTime) : null,
    lapTimeTrack: null,
  }));
  return [...cat, ...usr];
}

