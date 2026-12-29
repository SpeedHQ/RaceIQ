import { fireEvent, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, test } from "bun:test";
import type { TimeAttackRouteResponse, TimeAttackRoutesResponse } from "../../contracts/time-attack";
import { FreeRoamDetail } from "../../ui/track/FreeRoamDetail";
import { FreeRoamRoutePage } from "../../ui/track/free-roam/FreeRoamRoutePage";
import { FreeRoamRouteTab, TrackViewer, type TrackViewerTab } from "../../ui/TrackViewer";
import { desktopHalf, renderPages, serve, trackInfo, trackLaps } from "../support/tracks-page";

const MAP_URL = "/api/ac-evo/free-roam/eifel/map.svg";
const MAP_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100"><path class="road" d="M0 0L400 100"/>
  <circle class="marker" data-type="landmark" cx="10" cy="10"><title>Burgruine N\u00fcrburg</title><desc lang="en">Medieval castle ruin</desc></circle>
  <circle class="marker" data-type="hotel" cx="90" cy="40"><title>Hotel Adenau</title></circle></svg>`;
const EIFEL = { ...trackInfo({ id: "eifel", name: "Eifel", variant: "Freeroam", category: "free-roam", lapCount: 1 }), mapUrl: MAP_URL };
const outline = [{ x: 0, z: 0 }, { x: 400, z: 100 }];
const route = (id: string, name: string, runCount: number, best: { totalMs: number } | null = null) =>
  ({ id, name, checkpointCount: 2, lengthM: 412, cornerCount: 1, outline, runCount, best: best && { ...best, lapId: 1, carId: "a", carName: "Abarth", recordedAt: "2026-01-01T00:00:00Z" } });
const TIME_ATTACK: TimeAttackRoutesResponse = { routes: [route("ta_b", "Brücke", 2, { totalMs: 123545 }), route("ta_a", "Adenau", 1)] };
const SPRINTS: TimeAttackRoutesResponse = { routes: [route("sr_a", "Adenau Rennen", 0)] };

const ROUTE = {
  id: "ta_a", name: "Adenau",
  gates: [{ kind: "start", x: 0, z: 0 }, { kind: "checkpoint", x: 100, z: 0 }, { kind: "checkpoint", x: 200, z: 0 }, { kind: "finish", x: 400, z: 0 }],
  path: [0, 100, 200, 300, 400].map((x) => ({ x, z: 0 })), leftEdge: [], rightEdge: [], lengthM: 412,
  segments: [
    { kind: "corner", number: 1, startIndex: 0, endIndex: 2, startM: 0, endM: 200, lengthM: 200 },
    { kind: "straight", number: 1, startIndex: 2, endIndex: 4, startM: 200, endM: 400, lengthM: 200 },
  ],
  legs: [
    { startM: 0, endM: 100, distanceM: 100.4, corners: 1, longestStraightM: 12.6 },
    { startM: 100, endM: 200, distanceM: 99.7, corners: 0, longestStraightM: 90 },
    { startM: 200, endM: 400, distanceM: 200, corners: 0, longestStraightM: 200 },
  ],
  sectors: [
    { number: 1, startM: 0, endM: 100, startIndex: 0, endIndex: 1, fromGate: 0, toGate: 1, corners: [1] },
    { number: 2, startM: 100, endM: 200, startIndex: 1, endIndex: 2, fromGate: 1, toGate: 2, corners: [] },
    { number: 3, startM: 200, endM: 400, startIndex: 2, endIndex: 4, fromGate: 2, toGate: 3, corners: [] },
  ],
} as unknown as TimeAttackRouteResponse["route"];
const API = "/api/ac-evo/free-roam/eifel/routes";

let restore = () => {};
afterEach(() => restore());
// happy-dom has no layout, so SVG geometry has no extent of its own.
Object.assign(SVGSVGElement.prototype, { getBBox: () => ({ x: 0, y: 0, width: 400, height: 100 }) });

async function openEvo(path: string, laps: TimeAttackRouteResponse["laps"] = [], eifel: Omit<typeof EIFEL, "mapUrl"> & { mapUrl: string | null } = EIFEL) {
  ({ restore } = serve({
    [MAP_URL]: MAP_SVG,
    [`${API}/time-attack`]: TIME_ATTACK, [`${API}/sprint-race`]: SPRINTS,
    [`${API}/time-attack/ta_a`]: { route: ROUTE, laps }, [`${API}/sprint-race/sr_a`]: { route: { ...ROUTE, name: "Adenau Rennen" }, laps: [] },
  }));
  const queryClient = testQueryClient();
  queryClient.setQueryData(["tracks", "ac-evo"], [eifel, trackInfo()]);
  const list = (tab: TrackViewerTab) => () => <TrackViewer tab={tab}>{tab === "circuits" ? <p>Circuits page</p> : <FreeRoamRouteTab kind={tab} />}</TrackViewer>;
  const page = (kind: "time-attack" | "sprint-race", tab: "info" | "runs") => () => {
    const routeId = decodeURIComponent(location(kind));
    return <FreeRoamRoutePage kind={kind} routeId={routeId} tab={tab} FreeRoamRouteScene={() => null} />;
  };
  const location = (kind: string) => view.router.state.location.pathname.split(`/${kind}/`)[1]!.split("/")[0]!;
  const view = { router: undefined as unknown as Awaited<ReturnType<typeof renderPages>>["router"] };
  const rendered = await renderPages("ac-evo", "/ac-evo/start", {
    "ac-evo/tracks": list("circuits"), "ac-evo/tracks/time-attack": list("time-attack"), "ac-evo/tracks/sprint-race": list("sprint-race"),
    "ac-evo/tracks/$trackId/time-attack/$routeId": page("time-attack", "info"), "ac-evo/tracks/$trackId/time-attack/$routeId/runs": page("time-attack", "runs"),
    "ac-evo/tracks/$trackId/sprint-race/$routeId": page("sprint-race", "info"),
  }, queryClient);
  view.router = rendered.router;
  const open = (to: string) => rendered.router.navigate({ to: to as never });
  await open(path);
  const address = () => rendered.router.state.location.pathname;
  return { ...rendered, open, address };
}

test("the free-roam card counts recordings, not laps, and stays above the route tabs", async () => {
  const { user, address } = await openEvo("/ac-evo/tracks");
  const card = await screen.findByTestId("free-roam-hero");
  expect(card.textContent).toContain("1 recording");
  expect(card.textContent).not.toMatch(/recordings|\d laps?/);
  expect(screen.getByRole("tab", { name: "Circuits" }).getAttribute("aria-selected")).toBe("true");
  await user.click(screen.getByRole("tab", { name: "Sprints" }));
  await waitFor(() => expect(address()).toBe("/ac-evo/tracks/sprint-race"));
  await screen.findByTestId("free-roam-route-sr_a");
  expect(screen.getByTestId("free-roam-hero")).toBeDefined();
  expect(screen.queryByTestId("free-roam-route-ta_a")).toBeNull();
  await user.click(screen.getByRole("tab", { name: "Circuits" }));
  await screen.findByText("Circuits page");
  await user.click(screen.getByTestId("free-roam-hero"));
  await waitFor(() => expect(address()).toBe("/ac-evo/tracks/eifel"));
});

test("routes stay listed and open with their facts while the map is not installed", async () => {
  const { user, address } = await openEvo("/ac-evo/tracks/time-attack", [], { ...EIFEL, mapUrl: null });
  await user.click(await screen.findByTestId("free-roam-route-ta_a"));
  await waitFor(() => expect(address()).toBe("/ac-evo/tracks/eifel/time-attack/ta_a"));
  expect(await screen.findByText("No outline available")).toBeDefined();
  expect(screen.queryByTestId("free-roam-hero")).toBeNull();
});

test("route cards count runs and name the best one, and sprints show neither", async () => {
  const { user, address, open } = await openEvo("/ac-evo/tracks/sprint-race");
  expect((await screen.findByTestId("free-roam-route-sr_a")).textContent).not.toContain("recording");
  await open("/ac-evo/tracks/time-attack");
  const best = await screen.findByTestId("free-roam-route-ta_b");
  expect(best.textContent).toContain("2 recordings");
  expect(best.textContent).toContain("Best 2:03.545 · Abarth");
  const other = screen.getByTestId("free-roam-route-ta_a");
  expect(within(other).getByText("1 recording")).toBeDefined();
  expect(other.textContent).not.toContain("Best");
  await user.click(other);
  await waitFor(() => expect(address()).toBe("/ac-evo/tracks/eifel/time-attack/ta_a"));
  expect(await screen.findByTestId("time-attack-route-facts")).toBeDefined();
});

test("a route's info page states its gates, sectors and legs, and hovering one marks its stretch", async () => {
  await openEvo("/ac-evo/tracks/eifel/time-attack/ta_a");
  const facts = await screen.findByTestId("time-attack-route-facts");
  await screen.findByTestId("time-attack-route-line");
  expect([...document.querySelectorAll("[data-gate-kind]")].map((gate) => gate.getAttribute("aria-label"))).toEqual(["Start", "1", "2", "Finish"]);
  expect(facts.textContent).toContain("0.41 km");
  expect(screen.getAllByTestId("time-attack-leg").map((leg) => within(leg).getAllByRole("cell").map((cell) => cell.textContent)))
    .toEqual([["S → 1", "100", "1", "13"], ["1 → 2", "100", "0", "90"], ["2 → F", "200", "0", "200"]]);
  expect(screen.getAllByTestId("time-attack-sector-gates").map((gates) => gates.textContent)).toEqual(["S → 1", "1 → 2", "2 → F"]);
  expect(screen.getByTestId("time-attack-sector-1").textContent).toContain("T1");
  expect(screen.getAllByTestId("time-attack-segment").map((segment) => segment.dataset.segmentKind)).toEqual(["corner", "straight"]);
  const marked = () => screen.getByTestId("time-attack-route-highlight").getAttribute("points")!.split(" ").length;
  fireEvent.mouseEnter(screen.getAllByTestId("time-attack-segment")[0]!);
  expect(marked()).toBe(3);
  fireEvent.mouseLeave(screen.getAllByTestId("time-attack-segment")[0]!);
  fireEvent.mouseEnter(screen.getByTestId("time-attack-sector-2"));
  expect(marked()).toBe(2);
});

test("runs have their own page with the circuit lap table, and an untimed sector is a dash", async () => {
  const laps = trackLaps([[800, 97, "p", 123.545, [40, 41, 42.545], null], [801, 97, "p", 124.545, [40.5, 0, 84.045], null]]);
  const { container, user, address } = await openEvo("/ac-evo/tracks/eifel/time-attack/ta_a", laps);
  await user.click(await screen.findByRole("tab", { name: "Runs (2)" }));
  await waitFor(() => expect(address()).toBe("/ac-evo/tracks/eifel/time-attack/ta_a/runs"));
  await screen.findByTestId("track-lap-800");
  const table = within(desktopHalf(container));
  expect(table.getAllByTestId(/^track-lap-\d+$/).map((row) => row.dataset.testid)).toEqual(["track-lap-800", "track-lap-801"]);
  expect(within(table.getByTestId("track-lap-801")).getAllByRole("cell").filter((cell) => cell.textContent === "—")).toHaveLength(1);
  expect(table.getByTestId("pace-theoretical-total").textContent).toBe("2:03.545");
  expect(screen.queryByRole("tab", { name: "Community" })).toBeNull();
  await user.click(within(table.getByTestId("track-lap-801")).getByRole("button", { name: "Replay" }));
  await waitFor(() => expect(address()).toBe("/ac-evo/sessions/97/replay/801"));
});

test("a sprint has no runs, and an unknown route leads back to its list", async () => {
  const { user, address, open } = await openEvo("/ac-evo/tracks/eifel/sprint-race/sr_a");
  await screen.findByText("Adenau Rennen");
  expect(screen.queryByRole("tab")).toBeNull();
  await open("/ac-evo/tracks/eifel/time-attack/ta_missing");
  expect((await screen.findByTestId("time-attack-route-not-found")).textContent).toBe("Route not found");
  await user.click(screen.getByRole("button", { name: /Back/ }));
  await waitFor(() => expect(address()).toBe("/ac-evo/tracks/time-attack"));
});

test("place search ignores accents and narrows both the list and the map", async () => {
  ({ restore } = serve({ [MAP_URL]: MAP_SVG }));
  const { user, container } = await renderPages("ac-evo", "/map", { map: () => <FreeRoamDetail track={EIFEL} onBack={() => {}} /> });
  const places = within(screen.getByRole("complementary", { name: "Points of interest" }));
  const pins = () => container.querySelectorAll("[data-marker-type]").length;
  await waitFor(() => expect(pins()).toBe(2));
  await user.type(places.getByRole("searchbox"), "burgruine nurburg");
  expect(places.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Burgruine Nürburg"]);
  expect(pins()).toBe(1);
  await user.click(places.getByRole("button", { name: "Burgruine Nürburg" }));
  expect(places.getByText("Medieval castle ruin")).toBeDefined();
  await user.type(places.getByRole("searchbox"), "zzz");
  expect(places.getByText("No places match your search.")).toBeDefined();
  expect(pins()).toBe(0);
});
