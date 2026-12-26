import { ROOT_DIR } from "../root";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { optionValue } from "../lib/cli";
import { csvCell } from "../lib/csv";

const DEFAULT_TRACKS_SOURCE =
  "https://raw.githubusercontent.com/jasondilworth56/iracingdataapi/main/tests/mock_return_data/get_tracks.json";
const DEFAULT_ASSETS_SOURCE =
  "https://raw.githubusercontent.com/jasondilworth56/iracingdataapi/main/tests/mock_return_data/get_tracks_assets.json";
const DEFAULT_OUTPUT = resolve(ROOT_DIR, "packages/game-iracing-metadata/src/tracks.csv");
const MILES_TO_KM = 1.609344;

/**
 * Only alias layouts that are the same physical configuration as an existing
 * RaceIQ shared outline. The remaining layouts still receive their official
 * iRacing SVG map, but are not treated as telemetry-ready centerlines.
 */
const COMMON_TRACK_NAMES = new Map<number, string>([
  [18, "road-america"],
  [20, "homestead-oval"],
  [21, "homestead"],
  [26, "daytona"],
  [27, "daytona-oval"],
  [44, "silverstone-s"],
  [95, "sebring"],
  [126, "road-atlanta-s"],
  [127, "road-atlanta"],
  [128, "road-atlanta-s"],
  [133, "indianapolis-oval"],
  [145, "brands-hatch"],
  [146, "brands-hatch-indy"],
  [149, "zandvoort"],
  [153, "mid-ohio"],
  [163, "spa"],
  [165, "spa"],
  [168, "suzuka"],
  [178, "indianapolis-oval"],
  [180, "oulton-park"],
  [191, "daytona-oval"],
  [192, "daytona"],
  [199, "zolder"],
  [212, "interlagos"],
  [218, "montreal"],
  [219, "mount-panorama"],
  [229, "austin"],
  [233, "donington"],
  [239, "monza"],
  [249, "nurburgring-nord"],
  [250, "nurburgring"],
  [252, "nordschleife"],
  [253, "nurburgring-nord"],
  [259, "nurburgring-s"],
  [266, "imola"],
  [268, "le-mans"],
  [269, "le-mans-old"],
  [297, "snetterton"],
  [341, "silverstone"],
  [342, "silverstone-s2"],
  [343, "silverstone-s"],
  [345, "catalunya"],
  [352, "lime-rock"],
  [362, "homestead-oval"],
  [390, "hockenheim"],
  [391, "hockenheim-s"],
  [393, "hockenheim-s2"],
  [403, "spielberg"],
  [413, "budapest"],
  [433, "watkins-glen-s"],
  [434, "watkins-glen"],
  [444, "fuji"],
  [448, "indianapolis"],
  [453, "indianapolis-oval"],
  [465, "vir"],
  [466, "vir-gw"],
  [467, "vir-n"],
  [468, "vir-s"],
  [485, "zandvoort"],
  [498, "mugello"],
  [501, "misano"],
  [522, "indianapolis-oval"],
  [164, "spa"],
  [523, "spa"],
  [524, "spa"],
  [525, "spa"],
  [539, "miami"],
  [572, "mexico-city"],
  [586, "laguna-seca"],
]);

interface IRacingDataApiTrack {
  track_id?: unknown;
  track_name?: unknown;
  config_name?: unknown;
  location?: unknown;
  track_config_length?: unknown;
  track_dirpath?: unknown;
  category?: unknown;
  retired?: unknown;
  has_svg_map?: unknown;
  corners_per_lap?: unknown;
  pit_road_speed_limit?: unknown;
  number_pitstalls?: unknown;
  max_cars?: unknown;
  night_lighting?: unknown;
  rain_enabled?: unknown;
  latitude?: unknown;
  longitude?: unknown;
  time_zone?: unknown;
}

interface IRacingDataApiTrackAsset {
  track_id?: unknown;
  track_map?: unknown;
  track_map_layers?: {
    active?: unknown;
    pitroad?: unknown;
    "start-finish"?: unknown;
    turns?: unknown;
  };
}

interface SeedTrack {
  ordinal: number;
  name: string;
  location: string;
  country: string;
  variant: string;
  lengthKm: number;
  commonTrackName: string;
  category: string;
  path: string;
  mapUrl: string;
  pitMapUrl: string;
  startFinishMapUrl: string;
  turnsMapUrl: string;
  cornersPerLap: number;
  pitRoadSpeedLimitMph: number | null;
  numberPitStalls: number;
  maxCars: number;
  nightLighting: boolean;
  rainEnabled: boolean;
  latitude: number;
  longitude: number;
  timeZone: string;
  retired: boolean;
}



async function readSource(source: string): Promise<unknown> {
  if (/^https?:\/\//i.test(source)) {
    const response = await fetch(source, {
      headers: { "User-Agent": "RaceIQ iRacing track catalog seed" },
    });
    if (!response.ok) {
      throw new Error(
        `Could not download ${source}: ${response.status} ${response.statusText}`,
      );
    }
    return response.json();
  }

  const sourcePath = resolve(source);
  if (!existsSync(sourcePath)) {
    throw new Error(`Seed source does not exist: ${sourcePath}`);
  }
  return JSON.parse(readFileSync(sourcePath, "utf-8"));
}

function parseAssets(payload: unknown): Map<number, IRacingDataApiTrackAsset> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new Error("Expected an object from the iRacing /data/track/assets response");
  }

  const assets = new Map<number, IRacingDataApiTrackAsset>();
  for (const [key, value] of Object.entries(payload)) {
    const ordinal = Number(key);
    const asset = value as IRacingDataApiTrackAsset;
    if (!Number.isInteger(ordinal) || asset.track_id !== ordinal) {
      throw new Error(`Invalid /data/track/assets entry ${key}`);
    }
    assets.set(ordinal, asset);
  }
  return assets;
}

function parseTracks(
  payload: unknown,
  assets: Map<number, IRacingDataApiTrackAsset>,
  includeRetired: boolean,
): SeedTrack[] {
  if (!Array.isArray(payload)) {
    throw new Error("Expected an array from the iRacing /data/track/get response");
  }

  const tracks = payload.map((value, index): SeedTrack => {
    const row = value as IRacingDataApiTrack;
    if (
      !Number.isInteger(row.track_id) ||
      typeof row.track_name !== "string" ||
      !row.track_name.trim() ||
      (row.config_name != null && typeof row.config_name !== "string") ||
      typeof row.location !== "string" ||
      typeof row.track_config_length !== "number" ||
      !Number.isFinite(row.track_config_length) ||
      typeof row.track_dirpath !== "string" ||
      !row.track_dirpath.trim() ||
      typeof row.category !== "string" ||
      typeof row.retired !== "boolean" ||
      typeof row.has_svg_map !== "boolean" ||
      typeof row.corners_per_lap !== "number" ||
      !Number.isFinite(row.corners_per_lap) ||
      (row.pit_road_speed_limit != null &&
        (typeof row.pit_road_speed_limit !== "number" ||
          !Number.isFinite(row.pit_road_speed_limit))) ||
      typeof row.number_pitstalls !== "number" ||
      !Number.isFinite(row.number_pitstalls) ||
      typeof row.max_cars !== "number" ||
      !Number.isFinite(row.max_cars) ||
      typeof row.night_lighting !== "boolean" ||
      typeof row.rain_enabled !== "boolean" ||
      typeof row.latitude !== "number" ||
      !Number.isFinite(row.latitude) ||
      typeof row.longitude !== "number" ||
      !Number.isFinite(row.longitude) ||
      typeof row.time_zone !== "string"
    ) {
      throw new Error(
        `Invalid /data/track/get row at index ${index}: expected native identity, layout, specifications, capabilities, location, retired, and SVG fields`,
      );
    }

    const ordinal = row.track_id as number;
    const asset = assets.get(ordinal);
    const mapRoot =
      row.has_svg_map && typeof asset?.track_map === "string"
        ? asset.track_map
        : "";
    const activeLayer =
      typeof asset?.track_map_layers?.active === "string"
        ? asset.track_map_layers.active
        : "";
    const pitLayer =
      typeof asset?.track_map_layers?.pitroad === "string"
        ? asset.track_map_layers.pitroad
        : "";
    const startFinishLayer =
      typeof asset?.track_map_layers?.["start-finish"] === "string"
        ? asset.track_map_layers["start-finish"]
        : "";
    const turnsLayer =
      typeof asset?.track_map_layers?.turns === "string"
        ? asset.track_map_layers.turns
        : "";
    const locationParts = row.location
      .trim()
      .split(",")
      .map((part) => part.trim());

    return {
      ordinal,
      name: row.track_name.trim(),
      location: locationParts.slice(0, -1).join(", "),
      country: locationParts.at(-1) ?? "",
      variant: typeof row.config_name === "string" ? row.config_name.trim() : "",
      lengthKm: Number(((row.track_config_length as number) * MILES_TO_KM).toFixed(3)),
      commonTrackName: COMMON_TRACK_NAMES.get(ordinal) ?? "",
      category: row.category.trim(),
      path: `tracks\\${row.track_dirpath.replaceAll("/", "\\")}`,
      mapUrl: mapRoot && activeLayer ? new URL(activeLayer, mapRoot).href : "",
      pitMapUrl: mapRoot && pitLayer ? new URL(pitLayer, mapRoot).href : "",
      startFinishMapUrl:
        mapRoot && startFinishLayer
          ? new URL(startFinishLayer, mapRoot).href
          : "",
      turnsMapUrl: mapRoot && turnsLayer ? new URL(turnsLayer, mapRoot).href : "",
      cornersPerLap: row.corners_per_lap,
      pitRoadSpeedLimitMph:
        typeof row.pit_road_speed_limit === "number"
          ? row.pit_road_speed_limit
          : null,
      numberPitStalls: row.number_pitstalls,
      maxCars: row.max_cars,
      nightLighting: row.night_lighting,
      rainEnabled: row.rain_enabled,
      latitude: row.latitude,
      longitude: row.longitude,
      timeZone: row.time_zone.trim(),
      retired: row.retired,
    };
  });

  const filtered = includeRetired
    ? tracks
    : tracks.filter((track) => !track.retired);
  const ids = new Set<number>();
  const paths = new Set<string>();
  for (const track of filtered) {
    const normalizedPath = track.path.toLocaleLowerCase();
    if (ids.has(track.ordinal)) {
      throw new Error(`Duplicate iRacing track ID ${track.ordinal}`);
    }
    if (paths.has(normalizedPath)) {
      throw new Error(`Duplicate iRacing track path ${track.path}`);
    }
    ids.add(track.ordinal);
    paths.add(normalizedPath);
  }

  return filtered.sort((a, b) => a.ordinal - b.ordinal);
}

function writeCatalog(output: string, tracks: SeedTrack[]): void {
  const lines = [
    "ordinal,name,location,country,variant,lengthKm,commonTrackName,category,path,mapUrl,pitMapUrl,startFinishMapUrl,turnsMapUrl,cornersPerLap,pitRoadSpeedLimitMph,numberPitStalls,maxCars,nightLighting,rainEnabled,latitude,longitude,timeZone",
    ...tracks.map((track) =>
      [
        track.ordinal,
        track.name,
        track.location,
        track.country,
        track.variant,
        track.lengthKm,
        track.commonTrackName,
        track.category,
        track.path,
        track.mapUrl,
        track.pitMapUrl,
        track.startFinishMapUrl,
        track.turnsMapUrl,
        track.cornersPerLap,
        track.pitRoadSpeedLimitMph ?? "",
        track.numberPitStalls,
        track.maxCars,
        track.nightLighting,
        track.rainEnabled,
        track.latitude,
        track.longitude,
        track.timeZone,
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, `${lines.join("\n")}\n`, "utf-8");
}

const tracksSource =
  optionValue("--tracks-source") ??
  optionValue("--source") ??
  DEFAULT_TRACKS_SOURCE;
const assetsSource =
  optionValue("--assets-source") ??
  DEFAULT_ASSETS_SOURCE;
const output = resolve(optionValue("--output") ?? DEFAULT_OUTPUT);
const includeRetired = process.argv.includes("--include-retired");
const [tracksPayload, assetsPayload] = await Promise.all([
  readSource(tracksSource),
  readSource(assetsSource),
]);
const tracks = parseTracks(
  tracksPayload,
  parseAssets(assetsPayload),
  includeRetired,
);
writeCatalog(output, tracks);

console.log(
  `[iRacing Tracks] Seeded ${tracks.length} ${includeRetired ? "total" : "non-retired"} layouts to ${output}`,
);
console.log(`[iRacing Tracks] Tracks source: ${tracksSource}`);
console.log(`[iRacing Tracks] Assets source: ${assetsSource}`);
