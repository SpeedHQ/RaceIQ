import { loadAccSvgBoundaryByName } from "@raceiq/shared/racing/tracks/geometry/acc-svg";
import { loadAcEvoCenterLineByName, loadAcEvoRaceLineByName } from "@raceiq/shared/racing/tracks/geometry/ac-evo-svg";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { tryGetGame } from "@raceiq/shared/games/registry";
import { SHARED_DIR, USER_TRACKS_DIR } from "@raceiq/shared/platform/runtime/data-paths";
import { getAccSharedTrackName } from "@raceiq/game-acc-metadata/racing/tracks/catalogs/acc";
import { getF1TrackInfo } from "@raceiq/game-f1-2025-metadata/racing/tracks/catalogs/f1";
import { getFmBundledTrackName, getFmTrackName } from "@raceiq/game-fm-2023-metadata/racing/tracks/catalogs/fm";
import { getIRacingSharedTrackName } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";

export interface TrackPoint {
  x: number;
  z: number;
}

const ACC_2019_VARIANT: Record<number, number> = {
  11: 0,
  12: 1,
  13: 2,
  14: 3,
  15: 4,
  16: 5,
  17: 6,
  18: 7,
  19: 8,
  20: 9,
  21: 10,
};

function readDataFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf-8");
  } catch {
    return null;
  }
}

/** Resolve a string track ID through its registered adapter, then Forza fallback. */
export function resolveTrackName(trackId: string, gameId?: string): string {
  const adapter = gameId ? tryGetGame(gameId) : undefined;
  return adapter?.getTrackName(trackId)
    ?? (gameId === "fm-2023" && /^\d+$/.test(trackId)
      ? getFmTrackName(Number(trackId))
      : trackId);
}

/** Resolve a numeric catalog ordinal at the bundled-geometry boundary. */
export function getBundledTrackName(gameId: string, ordinal: number): string | undefined {
  if (gameId === "f1-2025") return getF1TrackInfo(ordinal)?.commonTrackName || undefined;
  if (gameId === "iracing") return getIRacingSharedTrackName(ordinal);
  if (gameId === "fm-2023") return getFmBundledTrackName(ordinal);
  if (gameId === "acc") {
    return getAccSharedTrackName(ACC_2019_VARIANT[ordinal] ?? ordinal);
  }
  // AC Evo geometry is resolved by native trackId, never by ordinal.
  if (gameId === "ac-evo") return undefined;
  return undefined;
}

export function computedAverageFileName(gameId: string, ordinal: number): string {
  const name = getBundledTrackName(gameId, ordinal);
  return name ? `${name}-computed-average` : `${ordinal}-computed-average`;
}

export function bundledTrackDir(gameId: string): string {
  return resolve(SHARED_DIR, "tracks", gameId);
}

export function toBundledPath(gameId: string, relativePath: string): string | null {
  const normalized = relativePath.startsWith("extracted/")
    ? relativePath.slice("extracted/".length)
    : relativePath;
  const match = normalized.match(/^(\w+)-(\d+)\.(json|csv)$/);
  if (!match) return normalized;
  const name = getBundledTrackName(gameId, Number.parseInt(match[2], 10));
  if (!name) return null;
  const kind = match[1] === "recorded" ? "centerline" : match[1];
  return `${name}-${kind}.${match[3]}`;
}

export function readUserOrBundled(gameId: string, relativePath: string): string | null {
  const userResult = readDataFile(resolve(USER_TRACKS_DIR, gameId, relativePath));
  if (userResult !== null) return userResult;
  const bundledPath = toBundledPath(gameId, relativePath);
  return bundledPath ? readDataFile(resolve(bundledTrackDir(gameId), bundledPath)) : null;
}

const bundledPointCache = new Map<string, TrackPoint[] | null>();
export function loadBundledPointCsvByName(
  name: string,
  gameId: string,
  suffix: "centerline" | "raceline",
): TrackPoint[] | null {
  if (!/^[a-z0-9_-]+$/i.test(name)) return null;
  const key = `${suffix}:${gameId}:${name}`;
  const cached = bundledPointCache.get(key);
  if (cached !== undefined) return cached;
  if (gameId === "acc" && suffix === "centerline") {
    const result = loadAccSvgBoundaryByName(name)?.centerLine ?? null;
    bundledPointCache.set(key, result);
    return result;
  }
  const native = acEvoNativeLine(name, gameId, suffix);
  if (native !== undefined) {
    bundledPointCache.set(key, native);
    return native;
  }
  const content = readDataFile(resolve(bundledTrackDir(gameId === "ac-evo" ? "acc" : gameId), `${name}-${suffix}.csv`));
  if (!content) {
    bundledPointCache.set(key, null);
    return null;
  }
  const points = content.split(/\r?\n/).slice(1).filter(Boolean).map((line) => {
    const [x, z] = line.split(",").map(Number);
    return { x, z };
  });
  const result = points.length > 10 ? points : null;
  bundledPointCache.set(key, result);
  return result;
}

/**
 * AC Evo lines come from the game's extracted track SVG. A track the installed game does not ship
 * reuses ACC's geometry for the same Kunos circuit: its SVG centreline, or (returning undefined)
 * its raceline CSV.
 */
function acEvoNativeLine(name: string, gameId: string, suffix: "centerline" | "raceline"): TrackPoint[] | null | undefined {
  if (gameId !== "ac-evo") return undefined;
  if (suffix === "raceline") return loadAcEvoRaceLineByName(name) ?? undefined;
  return loadAcEvoCenterLineByName(name) ?? loadAccSvgBoundaryByName(name)?.centerLine ?? null;
}

export function loadBundledPointCsv(
  ordinal: number,
  gameId: string,
  suffix: "centerline" | "raceline",
): TrackPoint[] | null {
  const key = `${suffix}:${gameId}:${ordinal}`;
  const cached = bundledPointCache.get(key);
  if (cached !== undefined) return cached;

  const name = getBundledTrackName(gameId, ordinal);
  if (!name) {
    bundledPointCache.set(key, null);
    return null;
  }

  if (gameId === "acc" && suffix === "centerline") {
    const points = loadAccSvgBoundaryByName(name)?.centerLine;
    const result = points && points.length > 10 ? points : null;
    bundledPointCache.set(key, result);
    return result;
  }
  const native = acEvoNativeLine(name, gameId, suffix);
  if (native !== undefined) {
    bundledPointCache.set(key, native);
    return native;
  }
  const content = readDataFile(resolve(bundledTrackDir(gameId === "ac-evo" ? "acc" : gameId), `${name}-${suffix}.csv`));
  if (!content) {
    bundledPointCache.set(key, null);
    return null;
  }

  try {
    const points = content
      .split(/\r?\n/)
      .slice(1)
      .filter(Boolean)
      .map((line) => {
        const [x, z] = line.split(",").map(Number);
        return { x, z };
      });
    const result = points.length > 10 ? points : null;
    bundledPointCache.set(key, result);
    return result;
  } catch {
    bundledPointCache.set(key, null);
    return null;
  }
}
