import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ams2Adapter, ams2CarCatalog, ams2TrackCatalog, getAMS2CatalogTrack, getAMS2DiscoveredTrackName, injectDiscoveredAMS2Identity, registerAMS2Identity } from "@raceiq/game-ams2-metadata/index";
import { ams2IdentityId } from "@raceiq/game-ams2-metadata/identity";
import { matchAMS2Layout, parseAMS2TrackSvg } from "@raceiq/game-ams2-metadata/track-boundaries";
import { ams2TrackGeometry } from "../src/track-geometry";
import { normalizeAMS2Frame } from "../src/normalizer";
import { encodeAMS2Frame } from "../src/frame";
import { AMS2_LAYOUT as L, AMS2_MEMORY_SIZE } from "../src/layout";

const assets = resolve(import.meta.dir, "../assets");
const catalog = JSON.parse(readFileSync(resolve(assets, "tracks.json"), "utf8")) as {
  tracks: { layout: string; trackSvg: string; lengthM: number }[];
};
const svgGeometry = (layout: string) => {
  const track = catalog.tracks.find(entry => entry.layout === layout)!;
  return parseAMS2TrackSvg(readFileSync(resolve(assets, track.trackSvg), "utf8"))!;
};

test("AMS2 Indy boundaries stay in the canonical telemetry frame with paired edges", () => {
  injectDiscoveredAMS2Identity([], [{ ordinal: 165370945, name: "BrandsHatch - BrandsHatch_Indy" }]);
  const boundaries = ams2TrackGeometry.boundaries(String(165370945))!;
  expect(boundaries).not.toBeNull();
  const expected = svgGeometry("BrandsHatch_Indy");
  expect(boundaries).toEqual({ ...expected, centerLine: expected.centerLine ?? null, raceLine: ams2TrackGeometry.raceLine(String(165370945)) });
  expect(boundaries.leftEdge).toHaveLength(380);
  expect(boundaries.rightEdge).toHaveLength(380);
  expect(boundaries.centerLine).toHaveLength(380);
  expect(boundaries.centerLine![0]).toEqual({ x: 29.7044, z: -14.4233 });
  for (let i = 0; i < boundaries.leftEdge.length; i++) {
    const left = boundaries.leftEdge[i]!, right = boundaries.rightEdge[i]!;
    expect(Math.hypot(right.x - left.x, right.z - left.z)).toBeGreaterThan(2);
    expect(Math.hypot(right.x - left.x, right.z - left.z)).toBeLessThan(40);
  }
  expect(boundaries.pitLane).toBeNull();
});

test("all bundled original layouts load by exact discovered variation", () => {
  expect(catalog.tracks).toHaveLength(236);
  expect(new Set(catalog.tracks.map(entry => entry.layout.toLowerCase())).size).toBe(236);
  for (const [index, entry] of catalog.tracks.entries()) {
    const ordinal = 900000000 + index;
    registerAMS2Identity(1, "Test car", ordinal, `Test location - ${entry.layout}`, entry.lengthM);
    const boundaries = ams2TrackGeometry.boundaries(String(ordinal));
    expect(boundaries, entry.layout).not.toBeNull();
    expect(boundaries!.leftEdge.length).toBe(boundaries!.rightEdge.length);
    expect(boundaries!.centerLine!.length).toBe(boundaries!.leftEdge.length);
    for (const points of [boundaries!.leftEdge, boundaries!.rightEdge, boundaries!.centerLine!]) {
      expect(points.every(p => Number.isFinite(p.x) && Number.isFinite(p.z)), entry.layout).toBe(true);
      expect(points.at(-1), entry.layout).toEqual(points[0]);
    }
    expect(boundaries!.pitLane, entry.layout).toBeNull();
  }
});

test("ambiguous, guessed and length-mismatched layout matches are refused", () => {
  const track = catalog.tracks.find(entry => entry.layout === "BrandsHatch_Indy")!;
  expect(matchAMS2Layout("BrandsHatch - brandshatch_indy", undefined, catalog.tracks)).toEqual(track);
  expect(matchAMS2Layout("BrandsHatch - BrandsHatch_GP", 1932, catalog.tracks)).toBeNull();
  expect(matchAMS2Layout("Brands Hatch Indy", undefined, catalog.tracks)).toBeNull();
  expect(matchAMS2Layout("BrandsHatch - BrandsHatch_Indy", 4000, catalog.tracks)).toBeNull();
  expect(matchAMS2Layout("BrandsHatch - BrandsHatch_Indy", undefined, [...catalog.tracks, track])).toBeNull();
  expect(ams2TrackGeometry.boundaries(String(899999999))).toBeNull();
  const cordoba = catalog.tracks.find(entry => entry.layout === "Cordoba")!;
  expect(matchAMS2Layout("Cordoba - Cordoba_International", cordoba.lengthM, catalog.tracks)).toEqual(cordoba);
  expect(matchAMS2Layout("Unknown", undefined, catalog.tracks)).toBeNull();
});

test("missing identities are retried and cached geometry cannot bypass a live length mismatch", () => {
  const ordinal = 899999998;
  expect(ams2TrackGeometry.boundaries(String(ordinal))).toBeNull();
  injectDiscoveredAMS2Identity([], [{ ordinal, name: "BrandsHatch - BrandsHatch_Indy" }]);
  const first = ams2TrackGeometry.boundaries(String(ordinal))!;
  expect(first).not.toBeNull();
  first.leftEdge[0]!.x = 123456;
  expect(ams2TrackGeometry.boundaries(String(ordinal))!.leftEdge[0]!.x).not.toBe(123456);
  registerAMS2Identity(1, "Test car", ordinal, "BrandsHatch - BrandsHatch_Indy", 4000);
  expect(ams2TrackGeometry.boundaries(String(ordinal))).toBeNull();
});

test("AMS2 map lookup does not substitute Indy for another track", () => {
  expect(ams2TrackGeometry.boundaries(String(1))).toBeNull();
});

test("persisted string track identities restore map lookup after startup", () => {
  injectDiscoveredAMS2Identity([], [{ trackId: "899999997", name: "BrandsHatch - BrandsHatch_Indy" }]);
  expect(ams2TrackGeometry.boundaries(String(899999997))?.leftEdge).toHaveLength(380);
});

test("AMS2 Indy reuses only the matching shared name and preserves native identity", () => {
  const id = "165370945";
  injectDiscoveredAMS2Identity([], [{ trackId: id, name: "BrandsHatch - BrandsHatch_Indy" }, { trackId: "899999996", name: "BrandsHatch - BrandsHatch_GP" }, { trackId: "1250765071", name: "Cordoba - Cordoba_International" }]);
  expect(ams2Adapter.getTrackName(id)).toBe("Brands Hatch Indy");
  expect(ams2Adapter.getSharedTrackName?.(id)).toBe("brands-hatch-indy");
  expect(getAMS2DiscoveredTrackName(id)).toBe("BrandsHatch - BrandsHatch_Indy");
  expect(ams2Adapter.getTrackIdByName?.("Brands Hatch Indy")).toBe(id);
  expect(ams2Adapter.getTrackIdByName?.("BrandsHatch - BrandsHatch_Indy")).toBe(id);
  expect(ams2Adapter.getSharedTrackName?.("899999996")).toBe("brands-hatch");
  expect(ams2Adapter.getSharedTrackName?.("1250765071")).toBeUndefined();
  expect(ams2Adapter.getTrackName("1250765071")).toBe("Cordoba International");
  expect(ams2TrackGeometry.boundaries(String(Number(id)))?.leftEdge).toHaveLength(380);
});

test("server inventory preserves recorded IDs and keeps historical and layout facts separate", () => {
  expect(ams2IdentityId("Volkswagen Polo")).toBe("325487790");
  expect(ams2IdentityId("Porsche 911 GT3 R")).toBe("854916192");
  expect(ams2IdentityId("BrandsHatch - BrandsHatch_Indy")).toBe("165370945");
  expect(ams2CarCatalog).toHaveLength(264);
  expect(ams2TrackCatalog).toHaveLength(223);
  expect(new Set(ams2CarCatalog.map(car => car.id)).size).toBe(264);
  expect(new Set(ams2TrackCatalog.map(track => track.id)).size).toBe(223);
  const p217 = ams2CarCatalog.find(car => car.name === "Ligier JS P217")!;
  expect(p217.serverIds).toHaveLength(2);
  expect(p217.classes).toEqual(["LMP2", "LMP2_Gen1"]);
  const historic = ams2TrackCatalog.find(track => track.layout === "Spa_Francorchamps_1970")!;
  const modern = ams2TrackCatalog.find(track => track.layout === "Spa_Francorchamps_2022")!;
  expect(historic.commonTrackName).toBeNull();
  expect(modern.commonTrackName).toBe("spa");
  for (const track of ams2TrackCatalog) if (track.commonTrackName) {
    expect(readFileSync(resolve(import.meta.dir, "../../shared/data/tracks/meta", `${track.commonTrackName}.json`), "utf8").length).toBeGreaterThan(0);
  }
});

test("cold inventory geometry and legacy aliases use only native AMS2 outlines", () => {
  const track = ams2TrackCatalog.find(track => track.layout === "Donington_GP")!;
  const outline = ams2TrackGeometry.outline(track.id);
  const expected = ams2TrackGeometry.boundaries(String(Number(track.id)))!.centerLine!;
  expect(outline).toEqual(expected);
  expect(outline!.length).toBeGreaterThan(100);
  const rawName = "Donington - Donington_GP", legacyId = ams2IdentityId(rawName);
  injectDiscoveredAMS2Identity([], [{ trackId: legacyId, name: rawName }]);
  expect(getAMS2CatalogTrack(legacyId)?.id).toBe(track.id);
  expect(ams2Adapter.getSharedTrackName?.(legacyId)).toBe("donington");
  expect(ams2TrackGeometry.outline(legacyId)).toEqual(expected);
  expect(ams2TrackGeometry.outline("2147483647", { sharedName: "spa" })).toBeNull();
});

test("Cordoba International uses the recording-verified standard archive, not GP", () => {
  const ordinal = 1250765071;
  registerAMS2Identity(1, "Test car", ordinal, "Cordoba - Cordoba_International", 3655.272705078125);
  const boundaries = ams2TrackGeometry.boundaries(String(ordinal))!;
  const original = svgGeometry("Cordoba");
  expect(boundaries).not.toBeNull();
  expect(boundaries.leftEdge).toEqual(original.leftEdge);
  expect(boundaries.rightEdge).toEqual(original.rightEdge);
  const track = catalog.tracks.find(entry => entry.layout === "Cordoba")!;
  expect(matchAMS2Layout("Cordoba - Cordoba_International", 4055.424805, catalog.tracks)).toBeNull();
  expect(matchAMS2Layout("Other location - Cordoba_International", undefined, [track])).toBeNull();
});

test("observed telemetry wins over a colliding server inventory ID", () => {
  const entry = ams2TrackCatalog.find(track => track.layout === "Donington_Nat")!;
  injectDiscoveredAMS2Identity([], [{ trackId: entry.id, name: "Custom location - Unlisted_layout" }]);
  expect(getAMS2CatalogTrack(entry.id)).toBeUndefined();
  expect(ams2Adapter.getTrackName(entry.id)).toBe("Custom location - Unlisted_layout");
  expect(ams2Adapter.getSharedTrackName?.(entry.id)).toBeUndefined();
  expect(ams2TrackGeometry.boundaries(String(Number(entry.id)))).toBeNull();
});

test("unsupported or malformed SVG geometry stays unavailable", () => {
  const path = (id: string) => `<path id="${id}" d="M 0 0 L 10 0 L 0 10 Z" />`;
  const svg = `<svg>${path("left")}${path("right")}${path("center-line")}</svg>`;
  expect(parseAMS2TrackSvg(svg)).not.toBeNull();
  for (const invalid of [svg.replace(path("left"), ""), svg.replace("L 10 0", "L NaN 0"), svg.replace("L 10 0", "C 1 2 3 4 5 6"), svg.replace("<svg>", '<svg transform="translate(5)">'), svg.replace("</svg>", `${path("left")}</svg>`)]) {
    expect(parseAMS2TrackSvg(invalid)).toBeNull();
  }
});

test("AMS2 1.7 catalog entries retain separate identities without invented assets", () => {
  for (const [name, className] of [
    ["McLaren MP4/5", "F-Classic_Gen3"],
    ["McLaren MP4/16", "F-V10_Gen2"],
    ["McLaren MP4/20", "F-V10_Gen3"],
    ["McLaren MP4/23", "F-V8_Gen2"],
  ]) {
    const car = ams2CarCatalog.find(entry => entry.name === name)!;
    expect(car.id).toBe(ams2IdentityId(name!));
    expect(car.classes).toEqual([className]);
    expect(car.serverIds).toEqual([]);
  }
  const track = ams2TrackCatalog.find(entry => entry.layout === "Istanbul Park")!;
  expect(track.name).toBe("Istanbul Park GP");
  expect(track.serverId).toBeNull();
  expect(track.geometryLayout).toBe("Istanbul_GP");
  expect(ams2TrackGeometry.outline(track.id)?.length).toBeGreaterThan(600);
});

test("Istanbul native telemetry resolves to its catalog identity and geometry", () => {
  const nativeName = "Istanbul - Istanbul_GP";
  const track = ams2TrackCatalog.find(entry => entry.layout === "Istanbul Park")!;
  expect(ams2IdentityId(nativeName)).toBe("1005364016");
  expect(ams2IdentityId("Istanbul Park")).toBe("580246233");
  expect(track).toMatchObject({ id: "1005364016", telemetryName: nativeName, serverId: null });
  expect(getAMS2CatalogTrack("1005364016")).toEqual(track);
  const memory = Buffer.alloc(AMS2_MEMORY_SIZE);
  memory.writeUInt32LE(14, L.mVersion);
  memory.writeInt32LE(1, L.mNumParticipants);
  memory.write("McLaren MP4/23", L.mCarName);
  memory.write("Istanbul", L.mTrackLocation);
  memory.write("Istanbul_GP", L.mTrackVariation);
  memory.writeFloatLE(5338.5888671875, L.mTrackLength);
  const packet = normalizeAMS2Frame(encodeAMS2Frame(memory, 1, 1))!;
  expect(packet.trackId).toBe(track.id);
  expect(packet.ams2?.trackName).toBe(nativeName);
  expect(ams2TrackGeometry.outline(packet.trackId)?.length).toBeGreaterThan(600);
});
