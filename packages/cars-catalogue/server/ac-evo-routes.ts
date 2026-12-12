import { Hono } from "hono";
import { getAllAcEvoCars, getAcEvoCarByDisplayName, getAcEvoCarClass, type AcEvoCar } from "@raceiq/game-ac-evo-metadata/racing/cars/ac-evo";
import { acEvoCarImageModel } from "@raceiq/game-ac-evo-metadata/car-images";

function catalogueCar(car: AcEvoCar) {
  return { id: car.id, name: car.name, class: car.class, imageModel: car.model ? acEvoCarImageModel(car.model) : null };
}

export const acEvoCarRoutes = new Hono()
  .get("/api/ac-evo/cars", (c) => {
    const cars = getAllAcEvoCars();
    cars.sort((a, b) => a.class.localeCompare(b.class) || a.name.localeCompare(b.name));
    return c.json(cars.map(catalogueCar));
  })
  .get("/api/ac-evo/cars/:carId", (c) => {
    const car = getAcEvoCarByDisplayName(c.req.param("carId"));
    return c.json(car ? catalogueCar(car) : null);
  })
  .get("/api/ac-evo/cars/:carId/class", (c) => {
    const carId = c.req.param("carId").trim();
    const car = getAllAcEvoCars().find((candidate) => candidate.id === carId);
    return c.json({ class: car ? getAcEvoCarClass(car.id) ?? null : null });
  });
