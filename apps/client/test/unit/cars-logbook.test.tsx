import { screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ComponentType } from "react";
import { CarsLogbook } from "../../src/components/logbook/CarsLogbook";
import { Route } from "../../src/routes/$gameid/cars";
import { renderLogbook, searchFor, serveLogbook, VISITS } from "../support/logbook-page";

const forza = (id: string, make: string, model: string, year: number, pi: number) => ({ id, make, model, year, specs: { pi, drivetrain: "RWD", hp: 500 } });
const FORZA = [forza("c1", "Ferrari", "Ferrari 296", 2022, 850), forza("c2", "Porsche", "911", 2020, 700), forza("c3", "Porsche", "918", 2015, 900)];
const lmu = (id: string, name: string, manufacturer: string, carClass: string) => ({ id, name, manufacturer, class: carClass, series: ["WEC"] });
const LMU = [lmu("c1", "Ferrari 499P", "Ferrari", "HYPERCAR"), lmu("c2", "Ferrari 296 GT3", "Ferrari", "LMGT3"), lmu("c3", "Toyota GR010", "Toyota", "HYPERCAR")];
const CARS: Partial<Record<string, unknown[]>> = {
  "fm-2023": FORZA,
  lmu: LMU,
  "f1-2025": [{ id: "c1", name: "McLaren" }],
  iracing: [{ id: "c1", name: "Mazda MX-5", category: "sports_car" }, { id: "c2", name: "Dallara", category: "formula_car" }],
};
const TRACKS = [{ id: "t1", name: "Road America", variant: "Full", lengthKm: 6.5 }, { id: "t2", name: "Suzuka", variant: "", lengthKm: 5.8 }];

let restore = () => {};
afterEach(() => restore());

function openCars(gameId: GameId, visits: unknown = VISITS) {
  let logbook = visits;
  restore = serveLogbook({
    "/api/logbook": () => logbook && { visits: logbook },
    "/api/tracks": () => TRACKS,
    "/api/cars": (id) => CARS[id!],
    "/api/acc/cars": () => [{ id: 1, name: "Aston Martin V8 Vantage", class: "GT3", specs: null }],
    "/api/ac-evo/cars": () => [{ id: "evo", name: "Alfa Romeo Giulia", class: "Unknown" }],
  });
  const view = renderLogbook(gameId, <CarsLogbook gameId={gameId} />);
  return { ...view, answerVisits: (next: unknown) => { logbook = next; } };
}

const strip = () => screen.findByRole("group", { name: "Cars you have driven, longest time first" });
const driven = async () => within(await strip()).getAllByRole("button").map((button) => button.dataset.testid!.replace("logbook-pick-", ""));
const shelves = () => within(screen.getByTestId("logbook-shelves"));
const shelfRows = () => shelves().queryAllByRole("button").map((button) => [...button.querySelectorAll("span")].map((span) => span.textContent).join(" "));
const list = (heading: string) => screen.getByRole("heading", { name: heading }).parentElement!.textContent!;

test("the longest driven car leads with its laps, distance, facts, gains and visits", async () => {
  const { user } = openCars("fm-2023");
  expect(await driven()).toEqual(["c1", "c2"]);
  const detail = () => screen.getByTestId("logbook-detail").textContent!;
  expect(within(screen.getByTestId("logbook-detail")).getByRole("heading").textContent).toBe("2022 Ferrari 296");
  expect(detail()).toContain("3 laps");
  expect(detail()).toContain("over 2 visits, last driven today");
  expect(detail()).toContain("DrivetrainRWD");
  expect(list("Best laps in this car")).toContain("1.000 s faster1:40.500");
  expect(list("Your visits")).toContain("Yesterday");

  await user.click(screen.getByTestId("logbook-pick-c2"));
  expect(screen.getAllByRole("button", { pressed: true }).map((button) => button.dataset.testid)).toEqual(["logbook-pick-c2"]);
  expect(detail()).toContain("1 lap");
  expect(detail()).toContain("last driven 2 weeks ago");
  expect(list("Best laps in this car")).toContain("No valid lap yet");
  expect(list("Best laps in this car")).not.toContain("faster");
});

test("search narrows the driven cars and the shelves, and says when nothing matches", async () => {
  openCars("fm-2023");
  expect(await driven()).toEqual(["c1", "c2"]);
  searchFor("porsche");
  expect(await driven()).toEqual(["c2"]);
  expect(shelfRows()).toEqual(["Porsche 2"]);
  searchFor("zzz");
  expect(screen.getByText("Nothing you have driven matches this search.")).toBeDefined();
  expect(screen.getByText("No cars match this search.")).toBeDefined();
  searchFor("");
  expect(await driven()).toEqual(["c1", "c2"]);
});

test("one shelf is open at a time, best car first, and a lone result opens by itself until closed", async () => {
  const { user } = openCars("fm-2023");
  await strip();
  const names = () => [...(screen.queryByTestId("logbook-shelf")?.children ?? [])].map((car) => car.querySelector("div")!.textContent);
  expect(names()).toEqual([]);
  searchFor("918");
  expect(names()).toEqual(["2015 918"]);
  await user.click(shelves().getByRole("button", { name: /Porsche/ }));
  expect(names()).toEqual([]);
  searchFor("");
  await user.click(shelves().getByRole("button", { name: /Porsche/ }));
  expect(names()).toEqual(["2015 918", "2020 911"]);
  await user.click(shelves().getByRole("button", { name: /Ferrari/ }));
  expect(names()).toEqual(["2022 296"]);
  await user.click(shelves().getByRole("button", { name: /Ferrari/ }));
  expect(names()).toEqual([]);
});

test("Le Mans Ultimate cars are shelved by maker and found by class and name", async () => {
  openCars("lmu");
  await strip();
  expect(shelfRows()).toEqual(["Ferrari 2", "Toyota 1"]);
  searchFor("hypercar");
  expect(shelfRows()).toEqual(["Ferrari 1", "Toyota 1"]);
  searchFor("");
  searchFor("GR010");
  expect(screen.getByTestId("logbook-shelf").textContent).toContain("GR010");
});

test("each game names its shelves, and only games with setups link to them", async () => {
  const shown: Record<string, unknown> = {};
  for (const gameId of ["fm-2023", "f1-2025", "acc", "ac-evo", "iracing", "lmu"] as const) {
    const { unmount } = openCars(gameId);
    await strip();
    shown[gameId] = [shelves().getByRole("heading").textContent, shelfRows()[0], screen.queryByRole("link", { name: "View setups" })?.getAttribute("href") ?? null];
    unmount();
    restore();
  }
  expect(shown).toEqual({
    "fm-2023": ["All cars by maker", "Ferrari 1", "/fm23/setups"],
    "f1-2025": ["All teams", "McLaren 1", "/f125/setups"],
    acc: ["All cars by maker", "Aston Martin 1", "/acc/setups"],
    "ac-evo": ["All cars by maker", "Alfa Romeo 1", "/ac-evo/setups"],
    iracing: ["All cars by class", "Formula Car 1", null],
    lmu: ["All cars by maker", "Ferrari 2", "/lmu/setups"],
  });
});

test("a failed request offers a retry, and without driving the catalogue still shows", async () => {
  const { user, answerVisits } = openCars("fm-2023", null);
  expect((await screen.findByRole("alert")).textContent).toContain("Could not load your driving history.");
  answerVisits([]);
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No driving yet. Drive a lap and it appears here.")).toBeDefined();
  expect(screen.queryByRole("group")).toBeNull();
  expect(screen.queryByTestId("logbook-detail")).toBeNull();
  expect(shelfRows()).toEqual(["Ferrari 1", "Porsche 2"]);
});

test("switching game replaces the driven cars and clears the search", async () => {
  const Page = Route.options.component as ComponentType;
  openCars("fm-2023").unmount();
  const { switchGame } = renderLogbook("fm-2023", <Page />);
  await strip();
  searchFor("zzz");
  expect(screen.queryByRole("group")).toBeNull();
  switchGame("f1-2025", <Page />);
  await waitFor(() => expect(screen.getByRole("heading", { name: "All teams" })).toBeDefined());
  expect(screen.getByRole<HTMLInputElement>("searchbox").value).toBe("");
  expect((await driven())[0]).toBe("c1");
});
