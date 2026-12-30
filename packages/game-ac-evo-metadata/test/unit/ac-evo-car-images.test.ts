import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";
import { loadKunosCarCatalog } from "@raceiq/shared/racing/cars/kunos-catalog";

const IMAGE_DIR = resolve(import.meta.dir, "../../../game-ac-evo/assets/public/car-images");
const cars = [...loadKunosCarCatalog("ac-evo").byId.values()];

// Catalog cars with no installed counterpart, so no extractable thumbnail.
const WITHOUT_IMAGE = [
  "alfa_romeo_giulia_gta",
  "bmw_m4_competition",
  "ferrari_488_pista",
  "ferrari_sf90_stradale",
  "honda_nsx_gt3_evo",
  "lamborghini_huracan_evo",
  "lamborghini_huracan_gt3_evo2",
  "lamborghini_revuelto",
  "mclaren_720s_gt3_evo",
  "mercedes_amg_gt3_2024",
  "porsche_992_gt3_r",
];

describe("AC Evo car images", () => {
  test("every catalog car resolves to an extracted image unless known to be uninstalled", () => {
    const missing: string[] = cars
      .filter((car) => !existsSync(resolve(IMAGE_DIR, `ac-evo-${acEvoCarImageModel(car.model)}.png`)))
      .map((car) => car.model)
      .sort();
    expect(missing).toEqual([...WITHOUT_IMAGE].sort());
  });
});
