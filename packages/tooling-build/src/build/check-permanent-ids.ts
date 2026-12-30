import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { GameId } from "@raceiq/shared/games/ids";
import type { FileProblem } from "./check-game-links";
import { CATALOG_LISTS, type CatalogEntry } from "./game-catalog-lists";

const words = (name: string) => new Set(name.normalize("NFKD").toLowerCase().match(/[a-z][a-z0-9]+/g) ?? []);

/** A new name is fine; a new name together with a new identity means the ID now stands for something else. */
function isReused(before: CatalogEntry, after: CatalogEntry): boolean {
  if (before.name === after.name || (before.key && before.key === after.key)) return false;
  const [oldWords, newWords] = [words(before.name), words(after.name)];
  return oldWords.isDisjointFrom(newWords);
}

const describe = ({ kind, id, name }: CatalogEntry) => `${kind} ${id} (${name})`;

/** Laps are stored with these IDs, so an ID must stay and keep its meaning. `readBase` reads the version before the change. */
export function checkPermanentIds(source: string, gameId: GameId, readBase: ((path: string) => string | null) | null): FileProblem[] {
  return CATALOG_LISTS[gameId].flatMap((list) => {
    const path = `${gameId}/catalog/${list.file}`;
    let entries: CatalogEntry[];
    try {
      entries = list.parse(readFileSync(join(source, path), "utf8"));
    } catch {
      return []; // checkGameLinks reports it.
    }
    const byId = new Map<string, CatalogEntry>();
    const problems: FileProblem[] = [];
    for (const entry of entries) {
      const first = byId.get(entry.id);
      if (first) problems.push({ path, problem: `uses the ID ${entry.id} for both ${first.name} and ${entry.name}` });
      else byId.set(entry.id, entry);
    }
    const base = readBase?.(path);
    if (!base) return problems;
    for (const before of list.parse(base)) {
      const after = byId.get(before.id);
      if (!after) problems.push({ path, problem: `${describe(before)} was removed; stored laps need its ID` });
      else if (isReused(before, after)) problems.push({ path, problem: `${describe(before)} now stands for ${after.name}; give the new ${after.kind} an ID of its own` });
    }
    return problems;
  });
}
