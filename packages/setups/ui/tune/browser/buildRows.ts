import { formatLapTime } from "@raceiq/client-platform/format/format";
import { m } from "@raceiq/client-platform/messages";

import { parseLapTime } from "@raceiq/frontend-pure/parse-lap-time";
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
    lapTimeSec: t.bestLapTime != null && t.bestLapTime > 0 ? t.bestLapTime : null,
    lapTimeRaw: t.bestLapTime != null && t.bestLapTime > 0 ? formatLapTime(t.bestLapTime) : null,
    lapTimeTrack: null,
  }));
  return [...cat, ...usr];
}

