import { initServerGameAdapters } from "../../../src/games/init";
import { expect, test } from "bun:test";
import { carRoutes } from "../../../src/routes/catalogue-cars";
import { trackRoutes } from "@raceiq/tracks-catalogue/server";
import { raceRoomTracks } from "@raceiq/game-raceroom-metadata/index";
import { registerDiscoveredTrack } from "@raceiq/db/discovered-tracks";

test("RaceRoom catalog APIs retain manufacturer, classes, liveries and distinct layouts after discovery", async () => {
  const headers = { "X-Game-Id": "raceroom" };
  const list = await carRoutes.request("/api/cars", { headers });
  expect(list.status).toBe(200);
  const cars = await list.json();
  expect(cars).toHaveLength(360);
  expect(cars.map((car: any) => car.name)).toEqual([...cars.map((car: any) => car.name)].sort((a: string, b: string) => a.localeCompare(b)));
  expect(cars.find((c: any) => c.id === "10914")).toMatchObject({ manufacturer: "Mazda", category: "Mazda MX-5 Cup", imageUrl: "" });
  expect(cars.find((c: any) => c.id === "10914")?.classes).toContain("Mazda MX-5 Cup");
  const detail = await carRoutes.request("/api/cars/10914", { headers });
  expect(await detail.json()).toMatchObject({ id: "10914", manufacturerId: "10978", classId: "10977", defaultLiveryId: "10916" });
  expect((await carRoutes.request("/api/cars/99999999", { headers })).status).toBe(404);
  await registerDiscoveredTrack("raceroom", "5794", "Observed telemetry label");
  const tracksResponse = await trackRoutes.request("/api/tracks?gameId=raceroom");
  expect(tracksResponse.status).toBe(200);
  const tracks = await tracksResponse.json();
  expect(tracks).toHaveLength(raceRoomTracks.length);
  expect(tracks.find((t: any) => t.id === "5794")).toMatchObject({ variant: "Südschleife National Circuit", commonTrackName: "spielberg", circuitId: "2521", hasOutline: false });
  expect(tracks.find((t: any) => t.id === "2556")).toMatchObject({ variant: "Grand Prix Circuit", commonTrackName: "spielberg" });
  expect(tracks.find((t: any) => t.id === "263")).toMatchObject({ commonTrackName: null });
});


test("RaceRoom detail and guide routes use native layout identity and shared circuit knowledge", async () => {
  initServerGameAdapters();
  const response = await trackRoutes.request("/api/tracks/5794?gameId=raceroom");
  expect(await response.json()).toMatchObject({ id: "5794", circuitId: "2521", variant: "Südschleife National Circuit" });
  expect((await trackRoutes.request("/api/tracks/99999999?gameId=raceroom")).status).toBe(404);
  const guide = await trackRoutes.request("/api/track-guide/2556?gameId=raceroom");
  expect(guide.status).toBe(200);
  expect(JSON.stringify(await guide.json())).toContain("Styrian");
});
