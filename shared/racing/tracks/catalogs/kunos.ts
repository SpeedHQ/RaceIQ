import { parseCsvLine } from "../../../core/csv";

export interface KunosTrack {
  id: number;
  name: string;
  variant: string;
  commonTrackName: string;
  setupFolder: string;
}

/** Parses a Kunos `tracks.csv`; each owning metadata package reads its own file. */
export function parseKunosTrackCatalog(raw: string): Map<number, KunosTrack> {
  const tracks = new Map<number, KunosTrack>();
  for (const line of raw.split(/\r?\n/).slice(1)) {
    if (!line.trim()) continue;
    const fields = parseCsvLine(line);
    const id = Number.parseInt(fields[0], 10);
    if (!Number.isInteger(id) || !fields[1]) continue;
    tracks.set(id, {
      id,
      name: fields[1].trim(),
      variant: fields[2]?.trim() ?? "",
      commonTrackName: fields[3]?.trim() ?? "",
      setupFolder: fields[4]?.trim() ?? "",
    });
  }
  return tracks;
}

export function normalizeKunosCatalogName(value: string): string {
  return value.toLowerCase().replace(/[-_\s]/g, "");
}
