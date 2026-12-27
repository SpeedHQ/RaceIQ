import { readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveLMUTrack } from "@raceiq/game-lmu-metadata/catalog";
import { subdirectories } from "./install";
import { readMasDirectory, readMasMember, type MasMember } from "./mas";

export interface LmuLayout {
  /** `<location>/<layout>` in lower case, as in the LMU track catalogue. */
  id: string;
  archive: string;
  collision: MasMember;
}

export interface LmuLayoutIndex {
  byId: Map<string, LmuLayout>;
  /** Layouts by the track name the game reports; `null` when several layouts share it. */
  byTrackName: Map<string, LmuLayout | null>;
}

const numericOrder = new Intl.Collator("en", { numeric: true });

function trackName(archive: string, members: readonly MasMember[]): string | undefined {
  const database = members.find(member => /\.gdb$/i.test(member.name));
  if (!database) return;
  return /^\s*TrackName\s*=\s*(.+?)\s*$/im.exec(readMasMember(archive, database).toString("latin1"))?.[1]?.toLowerCase();
}

interface FoundLayout {
  layout: LmuLayout;
  name?: string;
}

function layoutArchives(directory: string): string[] {
  return readdirSync(directory).filter(file => /^layout.*\.mas$/i.test(file)).map(file => join(directory, file));
}

/** Oldest installed version first within each location. */
function* installedArchives(locations: string): Generator<{ location: string; archive: string }> {
  for (const location of subdirectories(locations)) {
    for (const version of subdirectories(join(locations, location)).sort(numericOrder.compare)) {
      for (const archive of layoutArchives(join(locations, location, version))) yield { location, archive };
    }
  }
}

function readLayout(location: string, archive: string): FoundLayout | undefined {
  const members = readMasDirectory(archive);
  const collision = members.find(member => /\.cbash$/i.test(member.name));
  if (!collision) return;
  const id = `${location}/${collision.name.slice(0, -".cbash".length)}`.toLowerCase();
  return { layout: { id, archive, collision }, name: trackName(archive, members) };
}

function indexLayouts(found: ReadonlyMap<string, FoundLayout>): LmuLayoutIndex {
  const byId = new Map<string, LmuLayout>();
  const byTrackName = new Map<string, LmuLayout | null>();
  for (const [id, { layout, name }] of found) {
    byId.set(id, layout);
    if (name) byTrackName.set(name, byTrackName.has(name) ? null : layout);
  }
  return { byId, byTrackName };
}

/** Every layout under `Installed/Locations`, taking the newest installed version that has it. */
export function lmuLayoutIndex(locations: string): LmuLayoutIndex {
  const found = new Map<string, FoundLayout>();
  for (const { location, archive } of installedArchives(locations)) {
    try {
      const entry = readLayout(location, archive);
      if (entry) found.set(entry.layout.id, entry);
    } catch { /* One unreadable layout must not hide the others. */ }
  }
  return indexLayouts(found);
}

/** The installed layout for a recorded track ID. Tracks missing from the catalogue are recorded under the game's track name. */
export function findLmuLayout(index: LmuLayoutIndex, trackId: string): LmuLayout | undefined {
  const id = trackId.toLowerCase();
  return index.byId.get(id) ?? index.byId.get(resolveLMUTrack(trackId)?.id.toLowerCase() ?? "") ?? index.byTrackName.get(id) ?? undefined;
}
