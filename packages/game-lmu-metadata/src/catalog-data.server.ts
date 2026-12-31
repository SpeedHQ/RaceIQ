import { readCatalogJson } from "@raceiq/shared/platform/runtime/game-catalog";
import type * as Bundled from "./catalog-data.browser";

/** The data this run uses: an installed pack's, or the built-in copy. */
export const cars = readCatalogJson<typeof Bundled.cars>("lmu", "cars.json");
export const tracks = readCatalogJson<typeof Bundled.tracks>("lmu", "tracks.json");
