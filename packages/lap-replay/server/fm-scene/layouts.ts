import { statSync } from "node:fs";
import { join } from "node:path";
import { fmTracksZipPath } from "./install";
import { FmArchive } from "./zip";

export interface FmLayout {
  ordinal: number;
  venue: string;
  ribbon: string;
  binZip: string;
  ribbonZip: string;
}

const layoutMember = /^([^/\\]+)[/\\]ribbon_(\d{2})[/\\]difficulty[/\\]track_(\d+)(?:[_]|$)/i;

export function fmLayoutIndex(root: string, tracksDirectory: string): Map<number, FmLayout> {
  const layouts = new Map<number, FmLayout>();
  let archive: FmArchive | undefined;
  try {
    archive = FmArchive.open(fmTracksZipPath(root));
    const names = [...archive.entries().keys()].sort();
    for (const name of names) {
      const match = layoutMember.exec(name);
      if (!match) continue;
      const venue = match[1]!;
      const ribbon = match[2]!;
      const ordinal = Number(match[3]);
      if (!/^[A-Za-z0-9_.-]+$/.test(venue) || venue === "." || venue === ".." || !Number.isSafeInteger(ordinal) || layouts.has(ordinal)) continue;
      const ribbonZip = join(tracksDirectory, venue, `ribbon_${ribbon}.zip`);
      try {
        if (!statSync(ribbonZip, { throwIfNoEntry: false })?.isFile()) continue;
      } catch {
        continue;
      }
      layouts.set(ordinal, {
        ordinal,
        venue,
        ribbon,
        binZip: join(tracksDirectory, venue, "bin.zip"),
        ribbonZip,
      });
    }
  } catch {
    return layouts;
  } finally {
    archive?.close();
  }
  return layouts;
}
