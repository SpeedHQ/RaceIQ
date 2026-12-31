import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { saveTrackFacts, saveTrackGeometry } from "@raceiq/shared/racing/tracks/storage/meta";
import { packRepositoryPath } from "@raceiq/shared/racing/tracks/storage/pack-repository";
import type { TrackFacts } from "@raceiq/shared/racing/tracks/facts";
import type { TrackGeometry } from "@raceiq/shared/racing/tracks/geometry";

export interface BuiltLayout {
  slug: string;
  facts: TrackFacts;
  geometry: Record<string, TrackGeometry>;
}

export function writeMigrationOutputs(
  built: BuiltLayout[],
): { wroteFacts: number; wroteGeom: number } {
  let wroteFacts = 0;
  let wroteGeom = 0;
  for (const { slug, facts, geometry } of built) {
    saveTrackFacts(slug, facts);
    wroteFacts++;
    for (const [gameId, geom] of Object.entries(geometry)) {
      saveTrackGeometry(slug, gameId, geom);
      wroteGeom++;
    }
  }
  return { wroteFacts, wroteGeom };
}

export function removeMergedLegacyFiles(mergedAway: string[], metaDir: string): void {
  for (const slug of mergedAway) {
    rmSync(packRepositoryPath({ kind: "facts", slug }), { force: true });
    rmSync(resolve(metaDir, `${slug}.json`), { force: true });
  }
}

