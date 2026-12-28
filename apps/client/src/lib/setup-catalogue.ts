import type { SourceTab, TuneRow } from "@raceiq/setups/ui";
import { m } from "@raceiq/client-platform/messages";

// "1:23.456" | "83.456" -> seconds
export function parseSetupLap(raw: string | undefined): number | null {
  if (!raw) return null;
  const match = raw.match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  return (match[1] ? Number(match[1]) : 0) * 60 + Number(match[2]);
}

export function carFilterOptions(rows: TuneRow[], carNames: Record<string, string>) {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.carId, (counts.get(row.carId) ?? 0) + 1);
  const options = [...counts.entries()].map(([id, count]) => ({ value: id, label: carNames[id] ?? id, count })).sort((a, b) => b.count - a.count);
  return [{ value: "any", label: m.setup_any_car(), count: rows.length }, ...options];
}

export function trackFilterOptions(rows: TuneRow[], trackNames: Record<string, string>) {
  const counts = new Map<string, number>();
  for (const row of rows) if (row.trackId != null) counts.set(row.trackId, (counts.get(row.trackId) ?? 0) + 1);
  const options = [...counts.entries()].map(([id, count]) => ({ value: id, label: trackNames[id] ?? id, count })).sort((a, b) => b.count - a.count);
  return [{ value: "any", label: m.setup_any_track(), count: rows.length }, ...options];
}

export function catalogueSources(): SourceTab[] {
  return [{ key: "all", label: m.browser_all() }];
}
