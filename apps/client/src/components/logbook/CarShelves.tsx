import { useState } from "react";
import type { GameId } from "@raceiq/shared/games/ids";
import { m } from "@raceiq/client-platform/messages";
import { carGrouping, type LogbookCar } from "./cars";
import { CarPhoto, PiTag } from "./parts";
import { CARD, PRESSABLE, SECTION_HEADING } from "./styles";

const SHELF_COPY = {
  maker: { title: m.logbook_all_cars_by_maker, hint: m.logbook_pick_maker },
  class: { title: m.logbook_all_cars_by_class, hint: m.logbook_pick_class },
  team: { title: m.logbook_all_teams, hint: m.logbook_pick_team },
};

/** The whole catalog, one maker, class or team open at a time. */
/** Keeps a lone result, which opens by itself, closed once the driver closes it. */
const CLOSED = "";

export function CarShelves({ gameId, cars }: { gameId: GameId; cars: LogbookCar[] }) {
  const [picked, setPicked] = useState<string>();
  const copy = SHELF_COPY[carGrouping(gameId)];
  const shelves = new Map<string, LogbookCar[]>();
  for (const car of cars) {
    const shelf = shelves.get(car.group);
    if (shelf) shelf.push(car);
    else shelves.set(car.group, [car]);
  }
  const names = [...shelves.keys()].sort((a, b) => a.localeCompare(b));
  const open = picked !== undefined && shelves.has(picked) ? picked : names.length === 1 && picked !== CLOSED ? names[0] : undefined;
  const openCars = open === undefined ? [] : shelves.get(open)!.toSorted((a, b) => (b.pi ?? 0) - (a.pi ?? 0));

  return (
    <section data-testid="logbook-shelves" className={CARD}>
      <h2 className={SECTION_HEADING}>{copy.title()}</h2>
      {open === undefined ? (
        <p className="text-app-text-muted">{names.length > 0 ? copy.hint() : m.logbook_no_cars_match()}</p>
      ) : (
        <div data-testid="logbook-shelf" className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-4 py-4">
          {openCars.map((car) => (
            <div key={car.id}>
              <CarPhoto car={car} className="mb-[6px] h-[76px] w-full" />
              <div className="text-app-label">{car.shelfName}</div>
              {car.pi !== undefined && <PiTag pi={car.pi} />}
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 [column-gap:28px] [columns:220px]">
        {names.map((name) => (
          <button
            key={name}
            type="button"
            aria-expanded={name === open}
            onClick={() => setPicked(name === open ? CLOSED : name)}
            className={`flex w-full justify-between rounded-[4px] px-[6px] py-[5px] hover:bg-(--logbook-row-hover) hover:text-app-accent ${PRESSABLE} ${name === open ? "bg-app-card-raised text-app-accent" : ""}`}
          >
            <span>{name}</span>
            <span className="text-app-text-muted">{shelves.get(name)!.length}</span>
          </button>
        ))}
      </div>
    </section>
  );
}
