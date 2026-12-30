import { resolve } from "node:path";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import { packRepositoryPath, savePackRepositoryFile } from "@raceiq/shared/racing/tracks/storage/pack-repository";
import { fillMissingPerformance } from "./performance";
import { matchCatalog, readCatalog } from "./catalog";
import { carSpecsCsv, downloadImages, resolveImageUrls } from "./output";
import { fetchCarPages, fetchWikiCars } from "./wiki";

export async function main(): Promise<void> {
  const specsFile = { kind: "catalog", gameId: "fm-2023", path: "car-specs.csv" } as const;
  packRepositoryPath(specsFile);
  console.log("Step 1: Fetching car list...");
  const pageNames = await fetchCarPages();
  console.log(`  Found ${pageNames.length} car pages`);
  console.log("Step 2: Fetching individual car pages...");
  const wikiCars = await fetchWikiCars(pageNames);
  console.log(`\nStep 2 complete: ${wikiCars.length} / ${pageNames.length} cars parsed`);
  await fillMissingPerformance(wikiCars);
  console.log("\nStep 4: Resolving image URLs...");
  const imageUrls = await resolveImageUrls(wikiCars);
  console.log("\nStep 5: Matching to cars.csv...");
  const ourCars = readCatalog(resolve(gameCatalogDir("fm-2023"), "cars.csv"));
  const { rows, unmatched } = matchCatalog(ourCars, wikiCars, imageUrls);
  console.log(`  Matched: ${rows.length} / ${ourCars.length} (unmatched: ${unmatched.length})`);
  for (const value of unmatched) console.log(`    ${value}`);
  console.log("\nStep 6: Downloading car images...");
  await downloadImages(rows);
  const written = savePackRepositoryFile(specsFile, carSpecsCsv(rows));
  console.log(`\nWritten: ${written} (${rows.length} rows)`);
}
