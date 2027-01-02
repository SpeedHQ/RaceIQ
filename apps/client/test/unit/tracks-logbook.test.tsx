import { screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { TrackInfo } from "@raceiq/shared/racing/tracks/track-info";
import { TracksLogbook } from "../../src/components/logbook/TracksLogbook";
import { renderLogbook, searchFor, serveLogbook, VISITS } from "../support/logbook-page";

const track = (id: string, name: string, country: string, extra: Partial<TrackInfo> = {}): TrackInfo =>
  ({ id, name, location: "Town", country, variant: "Full", lengthKm: 6, hasOutline: false, createdAt: null, cornerCount: 1, ...extra });
const TRACKS = [
  track("t1", "Road America", "US", { hasOutline: true, lengthKm: 6.5 }), track("t2", "Suzuka", "JP"),
  track("n1", "Monza", "IT"), track("n2", "Spa", "BE"), track("n3", "Imola", "IT"), track("n4", "Zolder", "BE"),
  track("world", "Eifel", "DE", { category: "free-roam", mapUrl: "/map.svg" }),
];
const CARS = [{ id: "c1", make: "Ferrari", model: "296", year: 2022 }, { id: "c2", make: "Porsche", model: "911", year: 2020 }];
const OUTLINE = Array.from({ length: 40 }, (_, index) => ({ x: Math.cos((index / 40) * Math.PI * 2) * 500, z: Math.sin((index / 40) * Math.PI * 2) * 300 }));

let restore = () => {};
afterEach(() => restore());

function openTracks(visits: unknown = VISITS) {
  let logbook = visits;
  restore = serveLogbook({
    "/api/logbook": () => logbook && { visits: logbook },
    "/api/tracks": () => TRACKS,
    "/api/cars": () => CARS,
    "/api/track-outline/t1": () => OUTLINE,
    "/api/track-sectors/t1": () => ({ segments: [{ type: "corner", name: "T1", startFrac: 0.1, endFrac: 0.2, direction: "right", number: 1 }], totalDist: 6500 }),
  });
  return { ...renderLogbook("fm-2023", <TracksLogbook gameId="fm-2023" />), answerVisits: (next: unknown) => { logbook = next; } };
}

const strip = () => screen.findByRole("group", { name: "Tracks you have driven, longest time first" });
const driven = async () => within(await strip()).getAllByRole("button").map((button) => button.dataset.testid!.replace("logbook-pick-", ""));
const venues = () => screen.queryAllByTestId(/^logbook-venue-/).map((link) => link.dataset.testid!.replace("logbook-venue-", ""));
const link = (name: string) => screen.queryByRole("link", { name })?.getAttribute("href") ?? null;

test("the longest driven track leads with its best lap, gain, map, pace and visits", async () => {
  const { user } = openTracks();
  expect(await driven()).toEqual(["t1", "t2"]);
  const detail = within(screen.getByTestId("logbook-detail"));
  const text = () => screen.getByTestId("logbook-detail").textContent!;
  expect(text()).toContain("1:40.500");
  expect(text()).toContain("1.000 s faster than before");
  const map = await detail.findByRole("img", { name: "Map of Road America" });
  await waitFor(() => expect(map.querySelectorAll("[data-turn]")).toHaveLength(1));
  expect(detail.getByRole("img", { name: "Every lap in order, lower is faster" }).querySelectorAll("[data-best-lap]")).toHaveLength(1);
  expect(link("Review best lap")).toBe("/fm23/sessions/9004/replay/42");
  expect(link("Open track")).toBe("/fm23/tracks/t1");
  expect(text().indexOf("Open track")).toBeLessThan(text().indexOf("1:40.500"));
  expect(detail.getByText("1:40.500").compareDocumentPosition(map) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const visits = screen.getByRole("heading", { name: "Your visits" }).parentElement!.textContent!;
  expect(visits).toContain("Today");
  expect(visits).toContain("Yesterday");

  await user.click(screen.getByTestId("logbook-pick-t2"));
  expect(text()).toContain("No valid lap yet");
  expect(text()).not.toContain("faster than before");
  expect(link("Review best lap")).toBeNull();
  expect(link("Open track")).toBe("/fm23/tracks/t2");
});

test("new venues leave out driven tracks and free roam, open their own page, and three are suggested", async () => {
  openTracks();
  await strip();
  expect(venues().sort()).toEqual(["n1", "n2", "n3", "n4"]);
  expect(screen.getByTestId("logbook-venue-n1").getAttribute("href")).toBe("/fm23/tracks/n1");
  expect(within(screen.getByTestId("logbook-similar")).getAllByRole("link")).toHaveLength(3);
});

test("search narrows driven tracks and new venues, and says when nothing matches", async () => {
  openTracks();
  await strip();
  searchFor("suzuka");
  expect(await driven()).toEqual(["t2"]);
  expect(venues()).toEqual([]);
  searchFor("zzz");
  expect(screen.getByText("Nothing you have driven matches this search.")).toBeDefined();
  expect(screen.getByText("0 venues you have not driven yet")).toBeDefined();
  searchFor("");
  expect(await driven()).toEqual(["t1", "t2"]);
});

test("free-roam drives do not appear as driven tracks", async () => {
  openTracks([{ ...VISITS[0]!, sessionId: 9005, trackId: "world" }, ...VISITS]);
  expect(await driven()).toEqual(["t1", "t2"]);
});

test("a failed request offers a retry, and without driving the new venues still show", async () => {
  const { user, answerVisits } = openTracks(null);
  expect((await screen.findByRole("alert")).textContent).toContain("Could not load your driving history.");
  answerVisits([]);
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("No driving yet. Drive a lap and it appears here.")).toBeDefined();
  expect(screen.queryByTestId("logbook-detail")).toBeNull();
  expect(venues()).toHaveLength(6);
});
