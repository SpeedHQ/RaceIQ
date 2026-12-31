import type { SourceTab, TuneRow } from "@raceiq/setups/ui";
import { f1Teams } from "@raceiq/frontend-pure/f1-teams";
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

const F1_TEAM_ALIASES: Record<string, string> = {
  "Haas F1 Team": "Haas",
  "Kick Sauber": "Sauber",
  RB: "Racing Bulls",
  "Red Bull": "Red Bull Racing",
};

/** The game's id of a team the F1 setup provider names, or null for a custom team. */
export function f1TeamId(team: string): string | null {
  const name = F1_TEAM_ALIASES[team] ?? team;
  const id = f1Teams.find((entry) => entry.name === name)?.id;
  return id === undefined ? null : String(id);
}

/** The ACC setup provider's names for the game's cars. Its GT2 cars are not in the car catalog. */
const ACC_CAR_IDS: Record<string, string> = {
  "aston-martin-v8-vantage-gt3-1": "20",
  "audi-r8-lms-evo-gt3": "19",
  "audi-r8-lms-evo-ii-gt3": "31",
  "bentley-continental-gt3-2018": "8",
  "bmw-m2-cs": "27",
  "bmw-m4-gt3-1": "30",
  "bmw-m6-gt3-1": "7",
  "ferrari-296-gt3-1": "32",
  "ferrari-488-evo-gt3": "24",
  "ferrari-488-gt3": "2",
  "ford-mustang-gt3-1": "35",
  "honda-nsx-evo-gt3": "21",
  "lamborghini-huracan-evo2-gt3": "16",
  "lexus-rc-f-gt3-1": "15",
  "mclaren-570s": "59",
  "mclaren-650s-gt3": "5",
  "mclaren-720s-evo-gt3": "34",
  "mercedes-amg-evo-gt3": "25",
  "mercedes-amg-gt3": "1",
  "nissan-gtr-nismo-gt3-2018": "6",
  "porsche-911-gt3-r": "0",
  "porsche-911-ii-gt3r": "23",
  "porsche-992-gt3-cup": "28",
  "porsche-992-gt3-r": "33",
};

/** The ACC setup provider's names for the game's tracks. */
const ACC_TRACK_IDS: Record<string, string> = {
  Barcelona: "8",
  Bathurst: "23",
  "Brands Hatch": "2",
  COTA: "31",
  Donington: "27",
  Hungaroring: "9",
  Imola: "29",
  Indianapolis: "32",
  Kyalami: "22",
  "Laguna Seca": "25",
  Misano: "5",
  Monza: "0",
  Nordschleife: "35",
  "Nürburgring": "7",
  "Oulton Park": "26",
  "Paul Ricard": "4",
  "Red Bull Ring": "34",
  Silverstone: "3",
  Snetterton: "28",
  "Spa Franchorchamps": "6",
  Suzuka: "24",
  Valencia: "33",
  "Watkins Glen": "30",
  Zandvoort: "10",
  Zolder: "1",
};

export function accCarId(providerName: string): string | null {
  return ACC_CAR_IDS[providerName] ?? null;
}

export function accTrackId(providerName: string): string | null {
  return ACC_TRACK_IDS[providerName] ?? null;
}
