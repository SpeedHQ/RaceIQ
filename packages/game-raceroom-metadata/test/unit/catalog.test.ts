import { expect, test } from "bun:test";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseCsvLine } from "@raceiq/shared/core/csv";
import { raceRoomAdapter, raceRoomCars, raceRoomTracks, getRaceRoomSharedTrackName, registerRaceRoomTrack } from "@raceiq/game-raceroom-metadata/index";
import type { catalog as BundledCatalog } from "../../src/catalog-data.browser";
import { readCatalogJson } from "@raceiq/shared/platform/runtime/game-catalog";
import { buildCatalog, buildTracksCsv } from "../../scripts/update-catalog";

const catalog = readCatalogJson<typeof BundledCatalog>("raceroom", "catalog.json");

test("official catalog preserves unique model and layout identities and complete manufacturer/class references", () => {
  expect(raceRoomCars).toHaveLength(360);
  expect(raceRoomTracks).toHaveLength(191);
  expect(new Set(raceRoomCars.map(c => c.id)).size).toBe(raceRoomCars.length);
  expect(new Set(raceRoomTracks.map(t => t.id)).size).toBe(raceRoomTracks.length);
  for (const car of raceRoomCars) {
    expect(car.manufacturer.length).toBeGreaterThan(0);
    expect(car.classIds).toContain(car.classId);
    expect(car.classes).toContain(car.category);
    for (const id of car.classIds) expect(raceRoomAdapter.carClassNames?.[Number(id)]).toBeTruthy();
    expect(new Set(car.liveries.map(l => l.id)).size).toBe(car.liveries.length);
  }
  expect(raceRoomCars.find(c => c.id === "10914")).toMatchObject({ name: "Mazda MX-5 CUP 2019 ND2", manufacturer: "Mazda", classId: "10977", category: "Mazda MX-5 Cup", defaultLiveryId: "10916" });
  expect(raceRoomAdapter.carClassNames?.["4813"]).toBe("NSU TTS Cup");
});

test("generated tracks.csv matches every runtime layout and references existing circuit facts only", () => {
  const csv = readFileSync(resolve(import.meta.dir, "../../../game-raceroom-metadata/assets/catalog/tracks.csv"), "utf8").replaceAll("\r\n", "\n");
  expect(csv).toBe(buildTracksCsv(catalog));
  for (const line of csv.trim().split("\n").slice(1)) {
    const [id, name, variant, slug, circuitId] = parseCsvLine(line);
    expect(raceRoomTracks.find(t => t.id === id)).toMatchObject({ circuitName: name, variant, circuitId, commonTrackName: slug || null });
    expect(getRaceRoomSharedTrackName(id!)).toBe(slug || undefined);
    if (slug) expect(existsSync(resolve(import.meta.dir, "../../../shared/data/tracks/meta", `${slug}.json`))).toBe(true);
  }
  expect(getRaceRoomSharedTrackName("2520")).toBe("brands-hatch-indy");
  expect(getRaceRoomSharedTrackName("9958")).toBe("indianapolis-oval");
  expect(getRaceRoomSharedTrackName("2813")).toBe("nurburgring-nord");
  expect(getRaceRoomSharedTrackName("5095")).toBe("nordschleife");
  expect(getRaceRoomSharedTrackName("263")).toBeUndefined();
  expect(getRaceRoomSharedTrackName("unknown")).toBeUndefined();
  expect(raceRoomTracks.find(t => t.id === "5794")).toMatchObject({ circuitId: "2521", variant: "Südschleife National Circuit", commonTrackName: "spielberg" });
  expect(raceRoomTracks.find(t => t.id === "2556")?.variant).toBe("Grand Prix Circuit");
  registerRaceRoomTrack("5794", "Observed native label");
  expect(getRaceRoomSharedTrackName("5794")).toBe("spielberg");
});

test("prefers verified catalog names over stale discovered labels and preserves unknown layouts", () => {
  registerRaceRoomTrack("2520", "Brands Hatch Circuit - Indy - Indy");
  expect(raceRoomAdapter.getTrackName("2520")).toBe("Brands Hatch Circuit - Indy");
  expect(raceRoomAdapter.getTrackIdByName?.("Brands Hatch Circuit - Indy")).toBe("2520");

  const redBull = raceRoomTracks.find((track) => track.id === "5794")!;
  registerRaceRoomTrack("5794", "Observed stale Red Bull label");
  expect(raceRoomAdapter.getTrackName("5794")).toBe(redBull.name);
  expect(raceRoomAdapter.getTrackName("5794")).not.toBe("Observed stale Red Bull label");

  registerRaceRoomTrack("unknown-layout-test", "Discovered Unknown Layout");
  expect(raceRoomAdapter.getTrackName("unknown-layout-test")).toBe("Discovered Unknown Layout");
  expect(raceRoomAdapter.getTrackIdByName?.("Discovered Unknown Layout")).toBe("unknown-layout-test");
  expect(raceRoomAdapter.getTrackName("missing-layout-test")).toBe("RaceRoom layout #missing-layout-test");
});

test("refresh validates references, preserves multi-class membership and quotes CSV fields", () => {
  const source = {
    cars: { "1": { Id: 1, Name: "Model variant", BrandName: "Brand", CarManufacturer: 3, Class: 4, DefaultLivery: 7, liveries: [{ Id: 7, Name: "Paint", Class: 5 }] } },
    manufacturers: { "3": { Id: 3, Name: "Manufacturer" } },
    classes: { "4": { Id: 4, Name: "Class A", Cars: [{ Id: 1 }] }, "5": { Id: 5, Name: "Class B", Cars: [{ Id: 1 }] } },
    tracks: { "2": { Id: 2, Name: 'Circuit, "A"' } }, layouts: { "6": { Id: 6, Name: "Short", Track: 2, MaxNumberOfVehicles: 20 } },
  };
  const generated = buildCatalog(source, new Uint8Array([1, 2]), "test");
  expect(generated.carDetails["1"]?.classIds).toEqual(["4", "5"]);
  expect(buildTracksCsv(generated)).toContain('6,"Circuit, ""A""",Short,,2');
  expect(buildCatalog(source, new Uint8Array([1, 2]), "test")).toEqual(generated);
  source.layouts["6"].Track = 999;
  expect(() => buildCatalog(source, new Uint8Array(), "test")).toThrow("Invalid layout identity");
});
