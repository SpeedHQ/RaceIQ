import { readCatalogJson } from "@raceiq/shared/platform/runtime/game-catalog";
import type * as Bundled from "./catalog-data.browser";

/** The data this run uses: an installed pack's, or the built-in copy. */
export const catalog = readCatalogJson<typeof Bundled.catalog>("raceroom", "catalog.json");
