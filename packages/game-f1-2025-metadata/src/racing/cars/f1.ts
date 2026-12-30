import { parseCsvLine } from "@raceiq/shared/core/csv";
import { readCatalogText } from "@raceiq/shared/platform/runtime/game-catalog";

const teams = new Map<number, string>();
const raw = readCatalogText("f1-2025", "teams.csv");
for (const line of raw.split(/\r?\n/)) {
  if (!line.trim()) continue;
  const fields = parseCsvLine(line);
  const id = Number.parseInt(fields[0], 10);
  if (Number.isInteger(id) && fields[1]) teams.set(id, fields.slice(1).join(","));
}

function getF1TeamName(teamId: number): string {
  return teams.get(teamId) ?? `Team ${teamId}`;
}

export function hasF1CarOrdinal(ordinal: number): boolean {
  return teams.has(ordinal);
}
export function getAllF1Cars(): Array<{ id: string; name: string }> {
  return Array.from(teams, ([id, name]) => ({ id: String(id), name }));
}
export function getF1CarName(ordinal: number): string {
  return getF1TeamName(ordinal);
}
