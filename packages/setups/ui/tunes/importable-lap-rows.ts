import { formatLapTime } from "@raceiq/client-platform/format/format";
import { parseUtcTimestamp } from "@raceiq/frontend-pure/utc-date";
import type { ImportableLap } from "../../contracts";

export type ValidityFilter = "all" | "valid" | "invalid";

export interface ImportableLapRow {
  lap: ImportableLap;
  time: string;
  recordedAt: string;
  searchTexts: string[];
}

// Some locales put a narrow no-break space in formatted times, which nobody can type.
function searchText(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

export function importableLapRow(lap: ImportableLap): ImportableLapRow {
  const time = lap.lapTime > 0 ? formatLapTime(lap.lapTime) : "—";
  const recordedAt = parseUtcTimestamp(lap.createdAt).toLocaleString();
  return { lap, time, recordedAt, searchTexts: [time, lap.tuneName ?? "", recordedAt].map(searchText) };
}

export function filterLapRows(rows: ImportableLapRow[], search: string, validity: ValidityFilter): ImportableLapRow[] {
  const query = searchText(search);
  if (!query && validity === "all") return rows;
  return rows.filter(({ lap, searchTexts }) =>
    (validity === "all" || lap.isValid === (validity === "valid")) && searchTexts.some((text) => text.includes(query)));
}
