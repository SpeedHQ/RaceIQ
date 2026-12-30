import { packRepositoryPath, savePackRepositoryFile } from "@raceiq/shared/racing/tracks/storage/pack-repository";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { optionValue } from "../lib/cli";
import {
  IRACING_MAP_CACHE_VERSION,
  orientIRacingOvalMap,
} from "@raceiq/game-iracing/track-map";
import { parseIRacingActiveSvg } from "@raceiq/game-iracing/track-map-svg";
import {
  iRacingTrackMapPath,
  parseIRacingTrackMap,
  serializeIRacingTrackMap,
  type IRacingTrackMapFile,
} from "@raceiq/game-iracing-metadata/racing/tracks/track-map-file";
import {
  getAllIRacingTracks,
  getIRacingOvalDirection,
  type IRacingCatalogTrack,
} from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";

const PUBLIC_MAP_PREFIX = "https://members-assets.iracing.com/public/track-maps/";
const DOWNLOAD_CONCURRENCY = 8;
const FETCH_TIMEOUT_MS = 15_000;

function readCompleteCache(path: string, track: IRacingCatalogTrack): IRacingTrackMapFile | null {
  if (!existsSync(path)) return null;
  const parsed = parseIRacingTrackMap(readFileSync(path, "utf8"));
  return parsed &&
    parsed.version === IRACING_MAP_CACHE_VERSION &&
    parsed.mapUrl === track.mapUrl &&
    parsed.points.length >= 20 &&
    parsed.pitLines !== undefined &&
    parsed.startFinishAligned !== undefined &&
    parsed.forwardDirectionKnown !== undefined &&
    parsed.ribbonEdges !== undefined
    ? parsed
    : null;
}

async function fetchSvg(url: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": "RaceIQ iRacing track map vendor" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`${response.status} ${response.statusText}`);
    }
    return response.text();
  } finally {
    clearTimeout(timeout);
  }
}

async function downloadMap(track: IRacingCatalogTrack): Promise<IRacingTrackMapFile> {
  if (!track.mapUrl.startsWith(PUBLIC_MAP_PREFIX)) {
    throw new Error(`Unsupported map URL ${track.mapUrl}`);
  }
  const layerUrl = (name: string) => new URL(name, track.mapUrl).href;
  const [activeSvg, startFinishSvg, turnsSvg, pitRoadSvg] = await Promise.all([
    fetchSvg(track.mapUrl),
    fetchSvg(track.startFinishMapUrl || layerUrl("start-finish.svg")),
    fetchSvg(track.turnsMapUrl || layerUrl("turns.svg")),
    track.pitMapUrl ? fetchSvg(track.pitMapUrl) : null,
  ]);
  const parsed = parseIRacingActiveSvg(activeSvg, startFinishSvg, turnsSvg, pitRoadSvg);
  if (!parsed) throw new Error("Could not reconstruct centerline from active.svg");
  const ovalDirection = getIRacingOvalDirection(track.ordinal);
  const map = ovalDirection ? orientIRacingOvalMap(parsed, ovalDirection) : parsed;
  return {
    version: IRACING_MAP_CACHE_VERSION,
    mapUrl: track.mapUrl,
    points: map.points,
    labels: map.labels,
    pitLines: map.pitLines,
    startFinishAligned: map.startFinishAligned,
    forwardDirectionKnown: map.forwardDirectionKnown,
    ribbonEdges: map.ribbonEdges,
  };
}

const outputOption = optionValue("--output");
const outputDir = outputOption ? resolve(outputOption) : packRepositoryPath({ kind: "asset", gameId: "iracing", path: "track-maps" });
const sourceCacheDir = optionValue("--source-cache");
const reuseMaps = process.argv.includes("--reuse-maps");
const tracks = getAllIRacingTracks();
mkdirSync(outputDir, { recursive: true });

let nextIndex = 0;
let downloaded = 0;
let reused = 0;
const failures: string[] = [];

async function worker(): Promise<void> {
  while (nextIndex < tracks.length) {
    const track = tracks[nextIndex++];
    const outputPath = iRacingTrackMapPath(outputDir, track.ordinal);
    const sourcePath = sourceCacheDir
      ? iRacingTrackMapPath(resolve(sourceCacheDir), track.ordinal)
      : null;
    const cached =
      (sourcePath ? readCompleteCache(sourcePath, track) : null) ??
      (reuseMaps ? readCompleteCache(outputPath, track) : null);
    try {
      const map = cached ?? await downloadMap(track);
      const content = serializeIRacingTrackMap(map);
      if (outputOption) writeFileSync(outputPath, content, "utf8");
      else savePackRepositoryFile({ kind: "asset", gameId: "iracing", path: `track-maps/${basename(outputPath)}` }, content);
      if (cached) {
        reused += 1;
      } else {
        downloaded += 1;
      }
    } catch (error) {
      const name = track.variant ? `${track.name} - ${track.variant}` : track.name;
      failures.push(`${track.ordinal} ${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

await Promise.all(
  Array.from({ length: Math.min(DOWNLOAD_CONCURRENCY, tracks.length) }, () => worker()),
);

console.log(`[iRacing Track Maps] Wrote ${downloaded + reused}/${tracks.length} maps to ${outputDir}`);
console.log(`[iRacing Track Maps] Downloaded ${downloaded}; reused ${reused}`);
if (failures.length > 0) {
  throw new Error(`Failed to seed ${failures.length} iRacing track maps:\n${failures.join("\n")}`);
}
