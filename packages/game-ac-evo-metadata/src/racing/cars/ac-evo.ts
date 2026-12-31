import { acEvoCarImageModel } from "../../car-images";
import { loadKunosCarCatalog, type KunosCar, type KunosCarCatalog } from "@raceiq/shared/racing/cars/kunos-catalog";

export type AcEvoCar = Omit<KunosCar, "id"> & { id: string };

let catalog: KunosCarCatalog | undefined;
const discoveredById = new Map<string, AcEvoCar>();
const discoveredBySource = new Map<string, AcEvoCar>();

function getCatalog(): KunosCarCatalog {
  catalog ??= loadKunosCarCatalog("ac-evo");
  return catalog;
}

export function injectDiscoveredAcEvoCars(cars: { id: string; name: string; model?: string }[]): void {
  for (const car of cars) {
    const known = (car.model ? getCatalog().byModel.get(car.model) : undefined) ?? catalogCarByLooseName(car.name);
    const entry = { id: car.id, model: car.model || known?.model || "", name: car.name, class: known?.class ?? "Discovered" };
    discoveredById.set(car.id, entry);
    discoveredBySource.set(car.name.trim().normalize("NFC").toLowerCase(), entry);
  }
}

export function getAcEvoCarName(id: string): string {
  return discoveredById.get(id)?.name ?? getAcEvoCarByDisplayName(id)?.name ?? id;
}

export function getAcEvoCarByModel(model: string): AcEvoCar | undefined {
  const car = getCatalog().byModel.get(model);
  if (car) return { ...car, id: car.name.trim() };
  for (const entry of discoveredById.values()) {
    if (entry.model === model) return entry;
  }
  return undefined;
}

function looseNameKey(name: string): string {
  return name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

export function isSameAcEvoCar(name: string, otherName: string): boolean {
  return looseNameKey(name) === looseNameKey(otherName);
}

// The game reports some names with different punctuation than the catalog ("Ferrari SF25" vs "Ferrari SF-25").
function catalogCarByLooseName(name: string): KunosCar | undefined {
  const loose = looseNameKey(name);
  for (const car of getCatalog().byId.values()) {
    if (looseNameKey(car.name) === loose) return car;
  }
  return undefined;
}

export function getAcEvoCarByDisplayName(displayName: string): AcEvoCar | undefined {
  const needle = displayName.trim().normalize("NFC").toLowerCase();
  if (!needle) return undefined;
  const discovered = discoveredBySource.get(needle);
  if (discovered) return discovered;
  for (const car of getCatalog().byId.values()) {
    if (car.name.trim().normalize("NFC").toLowerCase() === needle) {
      return { ...car, id: displayName.trim() };
    }
  }
  const car = catalogCarByLooseName(displayName);
  return car && { ...car, id: displayName.trim() };
}

export function getAcEvoCarClass(id: string): string | undefined {
  return discoveredById.get(id)?.class ?? getAcEvoCarByDisplayName(id)?.class;
}

/** Folders whose own catalog row carries a name the game does not use for that car. */
const FOLDER_TO_NAMED_MODEL: Readonly<Record<string, string>> = { bmw_m4_gt3: "bmw_m4_gt3_evo" };

/** The car the game shows for an installed car folder, which is also the slug inside its setup files. */
export function getAcEvoCarByFolder(folder: string): AcEvoCar | undefined {
  const cars = getAllAcEvoCars();
  const model = FOLDER_TO_NAMED_MODEL[folder] ?? folder;
  return cars.find((car) => car.model === model) ?? cars.find((car) => car.model && acEvoCarImageModel(car.model) === folder);
}

export function getAllAcEvoCars(): AcEvoCar[] {
  const carsById = new Map<string, AcEvoCar>();
  for (const car of getCatalog().byId.values()) {
    const id = car.name.trim();
    carsById.set(id, { ...car, id });
  }
  for (const [id, car] of discoveredById) carsById.set(id, car);
  return [...carsById.values()];
}
