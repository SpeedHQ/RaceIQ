import { sortIRacingCars } from "@raceiq/frontend-pure/iracing-car-sort";
import { f1CarImage, f1Teams } from "@raceiq/frontend-pure/f1-teams";
import type { AccCatalogueCar, AcEvoCatalogueCar, Car, F1CatalogueCar, IRacingCatalogueCar, LMUCatalogueCar } from "@raceiq/cars-catalogue/contracts";
import { loadAccCars, loadAcEvoCars, loadCars, loadF1Cars, loadIRacingCars, loadLMUCars } from "@raceiq/cars-catalogue/ui";
import type { GameId } from "@raceiq/shared/games/ids";
import { m } from "@raceiq/client-platform/messages";

const LB_PER_KG = 1 / 0.45359237;

export interface LogbookCar {
  id: string;
  /** Name without the model year. */
  name: string;
  /** Full title, with the year where the game has one. */
  title: string;
  /** Name inside its maker, class or team group. */
  shelfName: string;
  /** Maker, class or team the car is listed under. */
  group: string;
  division?: string;
  imageUrl?: string;
  /** A square studio shot on an opaque backdrop, cropped to the car. */
  studioImage?: boolean;
  pi?: number;
  powerHp?: number;
  weightKg?: number;
  weightLb?: number;
  drivetrain?: string;
  searchTerms?: string;
}

type CarGrouping = "maker" | "class" | "team";

export function carGrouping(gameId: GameId): CarGrouping {
  switch (gameId) {
    case "f1-2025":
      return "team";
    case "iracing":
    case "ams2":
      return "class";
    default:
      return "maker";
  }
}

const known = (value: number | null | undefined) => (value && value > 0 ? value : undefined);
const byName = (a: LogbookCar, b: LogbookCar) => a.name.localeCompare(b.name);

function withoutMaker(name: string, maker: string): string {
  return name.startsWith(`${maker} `) ? name.slice(maker.length + 1) : name;
}

/** "HYPERCAR" reads as "Hypercar"; codes such as "GT3" and "LMP2" stay as they are. */
function classLabel(value: string): string {
  return value
    .split(/[_\s]+/)
    .map((part) => (part.length <= 4 || /\d/.test(part) ? part : `${part.charAt(0).toUpperCase()}${part.slice(1).toLowerCase()}`))
    .join(" ");
}

function categoryLabel(category: string): string {
  switch (category) {
    case "sports_car":
      return m.iracingcars_category_sports_car();
    case "formula_car":
      return m.iracingcars_category_formula_car();
    case "oval":
      return m.iracingcars_category_oval();
    case "dirt_oval":
      return m.iracingcars_category_dirt_oval();
    case "dirt_road":
      return m.iracingcars_category_dirt_road();
    case "discovered":
      return m.iracingcars_category_discovered();
    default:
      return category.replaceAll("_", " ");
  }
}

const TWO_WORD_MAKERS = ["Aston Martin", "Alfa Romeo", "Emil Frey"];

/** ACC and AC Evo publish the maker only as the start of the car's name. */
function makerFromName(name: string): string {
  return TWO_WORD_MAKERS.find((maker) => name.startsWith(maker)) ?? name.split(" ")[0];
}

function forzaSpecs(specs: Car["specs"]): Partial<LogbookCar> {
  if (!specs) return {};
  return {
    division: specs.division || undefined,
    imageUrl: specs.imageUrl || undefined,
    pi: known(specs.pi),
    powerHp: known(specs.hp),
    weightKg: known(specs.weightKg),
    weightLb: known(specs.weightLbs),
    drivetrain: specs.drivetrain || undefined,
  };
}

function forzaCar(car: Car): LogbookCar {
  const model = withoutMaker(car.model, car.make);
  const name = `${car.make} ${model}`;
  return {
    ...forzaSpecs(car.specs),
    id: car.id,
    name,
    title: `${car.year} ${name}`,
    shelfName: `${car.year} ${model}`,
    group: car.make,
  };
}

function accCar(car: AccCatalogueCar): LogbookCar {
  const maker = makerFromName(car.name);
  const weightKg = known(car.specs?.weightKg);
  return {
    id: String(car.id),
    name: car.name,
    title: car.name,
    shelfName: withoutMaker(car.name, maker),
    group: maker,
    division: car.class,
    imageUrl: `/game-images/acc/cars/acc-${car.id}.jpg`,
    powerHp: known(car.specs?.hp),
    weightKg,
    weightLb: weightKg && weightKg * LB_PER_KG,
    drivetrain: car.specs?.drivetrain || undefined,
  };
}

function acEvoCar(car: AcEvoCatalogueCar): LogbookCar {
  const maker = makerFromName(car.name);
  return {
    id: car.id,
    name: car.name,
    title: car.name,
    shelfName: withoutMaker(car.name, maker),
    group: maker,
    division: car.class === "Unknown" ? undefined : car.class,
    imageUrl: car.imageModel ? `/game-images/ac-evo/cars/ac-evo-${car.imageModel}.png` : undefined,
    studioImage: true,
  };
}

function classCar(car: IRacingCatalogueCar, studioImage: boolean): LogbookCar {
  const category = categoryLabel(car.category);
  const weightLb = known(car.weightLb);
  return {
    id: car.id,
    name: car.name,
    title: car.name,
    shelfName: car.name,
    group: category || m.common_unknown(),
    division: category || undefined,
    imageUrl: car.imageUrl || undefined,
    studioImage,
    powerHp: known(car.hp),
    weightKg: weightLb && weightLb / LB_PER_KG,
    weightLb,
    searchTerms: [car.shortName, car.searchTerms].filter(Boolean).join(" "),
  };
}

function lmuCar(car: LMUCatalogueCar): LogbookCar {
  return {
    id: car.id,
    name: car.name,
    title: car.name,
    shelfName: car.manufacturer ? withoutMaker(car.name, car.manufacturer) : car.name,
    group: car.manufacturer || m.common_unknown(),
    division: car.class ? classLabel(car.class) : undefined,
    imageUrl: car.imageUrl || undefined,
    searchTerms: car.series?.join(" "),
  };
}

function f1Car({ id, name }: F1CatalogueCar): LogbookCar {
  const team = f1Teams.find((candidate) => String(candidate.id) === id);
  return {
    id,
    name,
    title: name,
    shelfName: team?.chassis ?? name,
    group: name,
    division: team?.fullName,
    imageUrl: f1CarImage(id),
  };
}

export async function loadLogbookCars(gameId: GameId): Promise<LogbookCar[]> {
  switch (gameId) {
    case "acc":
      return (await loadAccCars()).map(accCar).sort(byName);
    case "ac-evo":
      return (await loadAcEvoCars()).map(acEvoCar).sort(byName);
    case "iracing":
    case "ams2":
      return sortIRacingCars((await loadIRacingCars(gameId)).map((car) => classCar(car, gameId === "iracing")));
    case "lmu":
      return (await loadLMUCars()).map(lmuCar).sort(byName);
    case "f1-2025":
      return (await loadF1Cars()).map(f1Car).sort(byName);
    default:
      return (await loadCars(gameId)).map(forzaCar).sort(byName);
  }
}
