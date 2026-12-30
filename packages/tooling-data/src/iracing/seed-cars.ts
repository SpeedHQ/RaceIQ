import { packRepositoryPath, savePackRepositoryFile } from "@raceiq/shared/racing/tracks/storage/pack-repository";
import { existsSync, statSync } from "node:fs";
import { basename, extname, resolve } from "node:path";
import { replaceGameFile } from "@raceiq/test-support/data/replace-game-file";
import { optionValue } from "../lib/cli";
import { runPool } from "../lib/pool";
import { readJsonSource } from "./read-json-source";
import { saveCatalogCsv } from "./save-catalog-csv";

const DEFAULT_SOURCE = "https://raw.githubusercontent.com/jasondilworth56/iracingdataapi/main/tests/mock_return_data/get_cars.json";
const CATALOG_FILE = { kind: "catalog", gameId: "iracing", path: "cars.csv" } as const;
const IMAGES_FOLDER = "public/iracing-car-images";
const PUBLIC_IMAGES_PREFIX = "/iracing-car-images";
const IMAGE_DOWNLOAD_CONCURRENCY = 8;

interface IRacingDataApiCar {
  car_id?: unknown;
  car_name?: unknown;
  car_name_abbreviated?: unknown;
  car_dirpath?: unknown;
  categories?: unknown;
  folder?: unknown;
  small_image?: unknown;
  hp?: unknown;
  car_weight?: unknown;
  has_headlights?: unknown;
  rain_enabled?: unknown;
  has_multiple_dry_tire_types?: unknown;
  search_filters?: unknown;
  retired?: unknown;
}

interface SeedCar {
  ordinal: number;
  name: string;
  path: string;
  category: string;
  imageUrl: string;
  sourceImageUrl: string;
  shortName: string;
  hp: number;
  weightLb: number;
  hasHeadlights: boolean;
  rainEnabled: boolean;
  hasMultipleDryTireTypes: boolean;
  searchTerms: string;
  retired: boolean;
}

function sourceImageUrl(folder: string, image: string): string {
  const normalizedFolder = folder.trim().replace(/\/+$/, "");
  const normalizedImage = image.trim().replace(/^\/+/, "");
  const slash = normalizedFolder.startsWith("/") ? "" : "/";
  return `https://images-static.iracing.com${slash}${normalizedFolder}/${normalizedImage}`;
}

function localImageUrl(ordinal: number, image: string): string {
  const extension = extname(image).toLowerCase();
  if (![".jpg", ".jpeg", ".png", ".webp"].includes(extension)) {
    throw new Error(`Unsupported iRacing car image extension for car ${ordinal}: ${image}`);
  }
  return `${PUBLIC_IMAGES_PREFIX}/${ordinal}${extension === ".jpeg" ? ".jpg" : extension}`;
}

function parseCars(payload: unknown, includeRetired: boolean): SeedCar[] {
  if (!Array.isArray(payload)) {
    throw new Error("Expected an array from the iRacing /data/car/get response");
  }

  const cars = payload.map((value, index): SeedCar => {
    const row = value as IRacingDataApiCar;
    if (
      !Number.isInteger(row.car_id) ||
      typeof row.car_name !== "string" ||
      !row.car_name.trim() ||
      typeof row.car_name_abbreviated !== "string" ||
      !row.car_name_abbreviated.trim() ||
      typeof row.car_dirpath !== "string" ||
      !row.car_dirpath.trim() ||
      !Array.isArray(row.categories) ||
      row.categories.length !== 1 ||
      typeof row.categories[0] !== "string" ||
      !row.categories[0].trim() ||
      typeof row.folder !== "string" ||
      !row.folder.trim() ||
      typeof row.small_image !== "string" ||
      !row.small_image.trim() ||
      typeof row.hp !== "number" ||
      !Number.isFinite(row.hp) ||
      typeof row.car_weight !== "number" ||
      !Number.isFinite(row.car_weight) ||
      typeof row.has_headlights !== "boolean" ||
      typeof row.rain_enabled !== "boolean" ||
      typeof row.has_multiple_dry_tire_types !== "boolean" ||
      typeof row.search_filters !== "string" ||
      typeof row.retired !== "boolean"
    ) {
      throw new Error(
        `Invalid /data/car/get row at index ${index}: expected native identity, category, image, specifications, capabilities, search filters, and retired`,
      );
    }
    const ordinal = row.car_id as number;
    const image = row.small_image.trim();
    return {
      ordinal,
      name: row.car_name.trim(),
      path: `cars\\${row.car_dirpath.replaceAll("/", "\\")}`,
      category: row.categories[0].trim(),
      imageUrl: localImageUrl(ordinal, image),
      sourceImageUrl: sourceImageUrl(row.folder, image),
      shortName: row.car_name_abbreviated.trim(),
      hp: row.hp,
      weightLb: row.car_weight,
      hasHeadlights: row.has_headlights,
      rainEnabled: row.rain_enabled,
      hasMultipleDryTireTypes: row.has_multiple_dry_tire_types,
      searchTerms: row.search_filters.trim(),
      retired: row.retired,
    };
  });

  const filtered = includeRetired ? cars : cars.filter((car) => !car.retired);
  const ids = new Set<number>();
  const paths = new Set<string>();
  for (const car of filtered) {
    const normalizedPath = car.path.toLocaleLowerCase();
    if (ids.has(car.ordinal)) {
      throw new Error(`Duplicate iRacing car ID ${car.ordinal}`);
    }
    if (paths.has(normalizedPath)) {
      throw new Error(`Duplicate iRacing car path ${car.path}`);
    }
    ids.add(car.ordinal);
    paths.add(normalizedPath);
  }

  return filtered.sort((a, b) => a.ordinal - b.ordinal);
}

async function downloadImage(car: SeedCar): Promise<Buffer> {
  const response = await fetch(car.sourceImageUrl, {
    headers: { "User-Agent": "RaceIQ iRacing car catalog vendor" },
  });
  if (!response.ok) {
    throw new Error(
      `Could not download image for iRacing car ${car.ordinal} from ${car.sourceImageUrl}: ${response.status} ${response.statusText}`,
    );
  }
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("image/")) {
    throw new Error(
      `Expected an image for iRacing car ${car.ordinal} from ${car.sourceImageUrl}, received ${contentType || "an unknown content type"}`,
    );
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length === 0) {
    throw new Error(`Downloaded an empty image for iRacing car ${car.ordinal} from ${car.sourceImageUrl}`);
  }
  return bytes;
}

function imageTarget(car: SeedCar, outputDir: string | undefined): { path: string; save: (bytes: Buffer) => void } {
  const name = basename(car.imageUrl);
  if (outputDir) {
    const path = resolve(outputDir, name);
    return { path, save: (bytes) => { replaceGameFile(path, bytes); } };
  }
  const file = { kind: "asset", gameId: "iracing", path: `${IMAGES_FOLDER}/${name}` } as const;
  return { path: packRepositoryPath(file), save: (bytes) => { savePackRepositoryFile(file, bytes); } };
}

async function downloadImages(
  cars: SeedCar[],
  outputDir: string | undefined,
  reuseImages: boolean,
): Promise<number> {
  let downloaded = 0;
  await runPool(cars, IMAGE_DOWNLOAD_CONCURRENCY, async (car) => {
    const { path, save } = imageTarget(car, outputDir);
    if (reuseImages && existsSync(path) && statSync(path).size > 0) return;
    save(await downloadImage(car));
    downloaded++;
  });
  return downloaded;
}

function writeCatalog(output: string | undefined, cars: SeedCar[]): void {
  saveCatalogCsv(
    CATALOG_FILE,
    output,
    "ordinal,name,path,category,imageUrl,shortName,hp,weightLb,hasHeadlights,rainEnabled,hasMultipleDryTireTypes,searchTerms",
    cars.map((car) => [
      car.ordinal,
      car.name,
      car.path,
      car.category,
      car.imageUrl,
      car.shortName,
      car.hp,
      car.weightLb,
      car.hasHeadlights,
      car.rainEnabled,
      car.hasMultipleDryTireTypes,
      car.searchTerms,
    ]),
  );
}

const source = optionValue("--source") ?? DEFAULT_SOURCE;
const outputOption = optionValue("--output");
const output = outputOption ? resolve(outputOption) : packRepositoryPath(CATALOG_FILE);
const imagesOption = optionValue("--images-output");
const imagesOutput = imagesOption && resolve(imagesOption);
const includeRetired = process.argv.includes("--include-retired");
const skipImages = process.argv.includes("--skip-images");
const reuseImages = process.argv.includes("--reuse-images");
const cars = parseCars(await readJsonSource(source, "RaceIQ iRacing car catalog seed"), includeRetired);
let downloadedImages = 0;
if (!skipImages) {
  downloadedImages = await downloadImages(cars, imagesOutput, reuseImages);
}
writeCatalog(outputOption && output, cars);

console.log(`[iRacing Cars] Seeded ${cars.length} ${includeRetired ? "total" : "non-retired"} cars to ${output}`);
console.log(
  skipImages
    ? "[iRacing Cars] Kept the existing bundled car images"
    : `[iRacing Cars] Downloaded ${downloadedImages} bundled car images to ${imagesOutput ?? packRepositoryPath({ kind: "asset", gameId: "iracing", path: IMAGES_FOLDER })}`,
);
console.log(`[iRacing Cars] Source: ${source}`);
