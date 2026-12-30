import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ams2Adapter, ams2CarCatalog, ams2TrackCatalog, getAMS2CatalogTrack, getAMS2DiscoveredTrackName, injectDiscoveredAMS2Identity, registerAMS2Identity } from "@raceiq/game-ams2-metadata/index";
import { ams2IdentityId } from "@raceiq/game-ams2-metadata/identity";
import { matchAMS2Layout, parseAMS2TrackSvg } from "@raceiq/game-ams2-metadata/track-boundaries";
import { ams2TrackGeometry } from "@raceiq/game-ams2/track-geometry";
import { normalizeAMS2Frame } from "@raceiq/game-ams2/normalizer";
import { encodeAMS2Frame } from "@raceiq/game-ams2/frame";
import { AMS2_LAYOUT as L, AMS2_MEMORY_SIZE } from "@raceiq/game-ams2/layout";

const assets = resolve(import.meta.dir, "../../assets");
const catalog = JSON.parse(readFileSync(resolve(import.meta.dir, "../../../game-ams2-metadata/assets/data/geometry.json"), "utf8")) as {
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
    const known = ["meta", "guides"].some(kind => existsSync(resolve(import.meta.dir, "../../../shared/data/tracks", kind, `${track.commonTrackName}.json`)));
    expect({ layout: track.layout, known }).toEqual({ layout: track.layout, known: true });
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

test("punctuation-only AMS2 catalog matches retain IDs and native geometry", () => {
  const reviewed = [
    {
      "id": "393495474",
      "catalog": "Jacarepagua_2005",
      "geometry": "Jacarepagua2005"
    },
    {
      "id": "-1081969582",
      "catalog": "Jacarepagua_OVAL",
      "geometry": "JacarepaguaOVAL"
    },
    {
      "id": "-467386624",
      "catalog": "Jacarepagua_SCB",
      "geometry": "JacarepaguaSCB"
    },
    {
      "id": "1891554116",
      "catalog": "Jacarepagua_SHORT",
      "geometry": "JacarepaguaSHORT"
    },
    {
      "id": "-696853932",
      "catalog": "Montreal_Historic",
      "geometry": "MontrealHistoric"
    },
    {
      "id": "880948150",
      "catalog": "Montreal_Historic_1991",
      "geometry": "MontrealHistoric_1991"
    },
    {
      "id": "-1239363445",
      "catalog": "Montreal_Modern",
      "geometry": "MontrealModern"
    },
    {
      "id": "-914088887",
      "catalog": "OultonPark_Classic",
      "geometry": "OultonParkClassic"
    },
    {
      "id": "-92069206",
      "catalog": "OultonPark_Fosters",
      "geometry": "OultonParkFosters"
    },
    {
      "id": "1820168870",
      "catalog": "OultonPark_Island",
      "geometry": "OultonParkIsland"
    },
    {
      "id": "-1736505524",
      "catalog": "Spa_Francorchamps_1970",
      "geometry": "Spa-Francorchamps_1970"
    },
    {
      "id": "1283905272",
      "catalog": "Spa_Francorchamps_1993",
      "geometry": "Spa-Francorchamps_1993"
    },
    {
      "id": "-1017131847",
      "catalog": "Spa_Francorchamps_2005",
      "geometry": "Spa-Francorchamps_2005"
    },
    {
      "id": "797987967",
      "catalog": "Spa_Francorchamps_2005_EC",
      "geometry": "Spa-Francorchamps_2005_EC"
    },
    {
      "id": "-1262750090",
      "catalog": "Spa_Francorchamps_2020",
      "geometry": "Spa-Francorchamps_2020"
    },
    {
      "id": "775712153",
      "catalog": "Spa_Francorchamps_2022",
      "geometry": "Spa-Francorchamps_2022"
    },
    {
      "id": "-1531498465",
      "catalog": "Spa_Francorchamps_2022_RX",
      "geometry": "Spa-Francorchamps_2022_RX"
    },
    {
      "id": "1063112912",
      "catalog": "Virginia_Full",
      "geometry": "VirginiaFull"
    },
    {
      "id": "-1592912773",
      "catalog": "Virginia_Grand",
      "geometry": "VirginiaGrand"
    },
    {
      "id": "2134032188",
      "catalog": "Virginia_North",
      "geometry": "VirginiaNorth"
    },
    {
      "id": "1284894334",
      "catalog": "Virginia_Patriot",
      "geometry": "VirginiaPatriot"
    },
    {
      "id": "-1235504884",
      "catalog": "Virginia_South",
      "geometry": "VirginiaSouth"
    }
  ];
  for (const { id, catalog: layout, geometry } of reviewed) {
    const track = ams2TrackCatalog.find(entry => entry.layout === layout)!;
    expect(track.id).toBe(id);
    expect(track.geometryLayout).toBe(geometry);
    const expected = svgGeometry(geometry);
    expect(ams2TrackGeometry.outline(id)).toEqual(expected.centerLine!);
    const nativeName = "Test location - " + layout;
    const nativeId = ams2IdentityId(nativeName);
    registerAMS2Identity(1, "Test car", nativeId, nativeName, track.lengthM!);
    expect(ams2TrackGeometry.outline(nativeId)).toEqual(expected.centerLine!);
    registerAMS2Identity(1, "Test car", nativeId, nativeName, track.lengthM! * 2);
    expect(ams2TrackGeometry.outline(nativeId)).toBeNull();
  }
});

test("reviewed AMS2 historical and configuration matches preserve IDs and native outlines", () => {
  const reviewed = [
    ["799677855", "Buenos_Aires_Circuito_12", "Buenos_Aires_12"],
    ["-430748509", "Buenos_Aires_Circuito_15", "Buenos_Aires_15"],
    ["-1914387303", "Buenos_Aires_Circuito_6", "Buenos_Aires_6"],
    ["-44643975", "Buenos_Aires_Circuito_6T", "Buenos_Aires_6T"],
    ["-1297377774", "Buenos_Aires_Circuito_7", "Buenos_Aires_7"],
    ["-444279793", "Buenos_Aires_Circuito_8", "Buenos_Aires_8"],
    ["325651039", "Buenos_Aires_Circuito_9", "Buenos_Aires_9"],
    ["788137081", "Circuit_de_Catalunya_GP", "Barcelona_GP"],
    ["-2045930240", "Circuit_de_Catalunya_GP_NC", "Barcelona_GP_NC"],
    ["-1460882916", "Circuit_de_Catalunya_NATL_NC", "Barcelona_NATL_NC"],
    ["-1698375535", "Circuit_de_Catalunya_RX", "Barcelona_RX"],
    ["705412912", "Daytona_Nascar_Road_Course", "Daytona_Nascar_Road"],
    ["-844021865", "GranjaVianaKart101", "Granja_Viana_KGV101"],
    ["553029608", "GranjaVianaKart102", "Granja_Viana_KGV102"],
    ["1153901510", "GranjaVianaKart121", "Granja_Viana_KGV121"],
    ["1003427592", "Imola_GP_1972", "Imola_72"],
    ["1544603199", "Imola_GP_1988", "Imola_88"],
    ["-29732804", "Imola_GP_2001", "Imola_01"],
    ["-1548942089", "Jerez_GP1988", "Jerez_1988"],
    ["1406264747", "Jerez_GP2019", "Jerez_2019"],
    ["1446740417", "Le_Mans_Circuit_Bugatti", "Le_Mans_Bugatti"],
    ["-533867030", "Silverstone_1975_No_Chicane", "Silverstone_1975nc"],
    ["1648317775", "Silverstone_2001_International", "Silverstone_2001_Intl"],
    ["-507834810", "Silverstone_2001_National", "Silverstone_2001_Nat"],
    ["-1470317805", "Snetterton_100", "Snetterton2019_100"],
    ["-1338478783", "Snetterton_200", "Snetterton2019_200"],
    ["987592900", "Snetterton_300", "Snetterton2019_300"],
    ["-923996694", "CurveloLong", "Curvelo"],
    ["-203742941", "CurveloShort", "Curvelob"],
    ["-676667056", "Ibarra_Reverse", "Ibarra_R"],
    ["-1478712571", "Interlagos_GP", "Interlagos"],
    ["-1540556268", "Londrina_short", "Londrina"],
    ["-498735748", "OultonPark_International", "OultonPark"],
    ["-108853074", "Taruma_Chicane", "TarumaC"],
    ["2074495683", "Taruma_Internacional", "Taruma"],
    ["1956507207", "VeloCittaClubDay", "VelocittaCD"],
    ["-875185854", "Watkins_Glen_GP", "Watkins_Glen"],
  ] as const;
  for (const [id, layout, geometry] of reviewed) {
    const track = ams2TrackCatalog.find(entry => entry.layout === layout)!;
    expect(track.id).toBe(id);
    expect(track.geometryLayout).toBe(geometry);
    expect(ams2TrackGeometry.outline(id)).toEqual(svgGeometry(geometry).centerLine!);
    const nativeName = "Test location - " + layout;
    const nativeId = ams2IdentityId(nativeName);
    registerAMS2Identity(1, "Test car", nativeId, nativeName, track.lengthM!);
    expect(ams2TrackGeometry.outline(nativeId)).toEqual(svgGeometry(geometry).centerLine!);
  }
});

// Stage 3: verified stock-cache variations and historical aliases.
const stage3Mappings = [
  [
    "202837760",
    "Brasilia_Full",
    "Brasilia"
  ],
  [
    "-869897529",
    "Cascais_1988",
    "Estoril_1988"
  ],
  [
    "-1015082583",
    "Cascais_Alternate",
    "Estoril_2019_T"
  ],
  [
    "-916478809",
    "Cascavel2",
    "Cascavel"
  ],
  [
    "-939269561",
    "CopaSaoPauloStage2",
    "Granja_Viana_CSP2"
  ],
  [
    "844082431",
    "CuritibaInternacional",
    "Curitiba"
  ],
  [
    "467707118",
    "Daytona_Road_Course",
    "Daytona_Circuit"
  ],
  [
    "2054003546",
    "Daytona_Speedway_Tri_Oval",
    "Daytona"
  ],
  [
    "-438882031",
    "GoianiaMixed",
    "Goiania"
  ],
  [
    "2111076703",
    "Ibarra2",
    "Ibarra"
  ],
  [
    "731129913",
    "Imola_GP_2018",
    "Imola"
  ],
  [
    "809214670",
    "Ortona1",
    "Ortona"
  ],
  [
    "-398562049",
    "Road_America_RC",
    "Road_America"
  ],
  [
    "761562120",
    "Salvador_Street_Circuit",
    "Salvador"
  ],
  [
    "1932830334",
    "SantaCruzDoSul",
    "SantaCruz"
  ],
  [
    "-931849903",
    "Silverstone_GP",
    "Silverstone_2019"
  ],
  [
    "1170932587",
    "Spa_Francorchamps_1970_1000km",
    "Spa-Francorchamps_1970_NC"
  ],
  [
    "735562025",
    "Spielberg_Modern",
    "Spielberg_GP"
  ],
  [
    "1882187011",
    "VeloCitta1",
    "Velocitta"
  ],
  [
    "193535285",
    "Velopark_2010",
    "Velopark"
  ],
  [
    "-1642426225",
    "Velopark_2017",
    "Velopark2"
  ],
  [
    "-1732031247",
    "Velopark_2017_STT",
    "Velopark2_STT"
  ],
  [
    "1650761166",
    "Cascais",
    "Estoril_2019"
  ],
  [
    "2135405654",
    "CampoGrande1",
    "CampoGrande"
  ]
] as const;

test("Stage 3 AMS2 mappings preserve IDs, geometry and runtime length validation", () => {
  for (const [id, layout, geometry] of stage3Mappings) {
    const track = ams2TrackCatalog.find(entry => entry.layout === layout)!;
    expect(track.id).toBe(id);
    expect(track.geometryLayout).toBe(geometry);
    expect(ams2TrackGeometry.outline(id)).toEqual(svgGeometry(geometry).centerLine!);
    const nativeName = `Test location - ${layout}`;
    const recordedId = ams2IdentityId(nativeName);
    registerAMS2Identity(1, "Test car", recordedId, nativeName, track.lengthM!);
    expect(getAMS2CatalogTrack(recordedId)?.id).toBe(id);
    expect(ams2TrackGeometry.outline(recordedId)).toEqual(svgGeometry(geometry).centerLine!);
    registerAMS2Identity(1, "Test car", recordedId, nativeName, track.lengthM! * 2);
    expect(ams2TrackGeometry.outline(recordedId)).toBeNull();
  }
});

test.each([
  ["Cascais - Cascais_GP", "Cascais", "Estoril_2019"],
  ["Cascais - Cascais", "Cascais", "Estoril_2019"],
  ["CampoGrande - CampoGrande", "CampoGrande1", "CampoGrande"],
  ["CampoGrande - CampoGrande1", "CampoGrande1", "CampoGrande"],
])("historical and current name %s resolves without changing recording ID", (name, layout, geometry) => {
  const recordedId = ams2IdentityId(name);
  const track = ams2TrackCatalog.find(entry => entry.layout === layout)!;
  registerAMS2Identity(1, "Test car", recordedId, name, track.lengthM!);
  expect(getAMS2CatalogTrack(recordedId)?.id).toBe(track.id);
  expect(ams2TrackGeometry.outline(recordedId)).toEqual(svgGeometry(geometry).centerLine!);
});

test("AMS2 catalog coverage and CSV mirror remain consistent", () => {
  const csv = readFileSync(resolve(import.meta.dir, "../../../game-ams2-metadata/assets/data/tracks.csv"), "utf8").trimEnd().split(/\r?\n/);
  const fields = ["id", "serverId", "layout", "telemetryName", "name", "variant", "nativeLengthM", "lengthM", "geometryLayout", "commonTrackName", "gridSize"] as const;
  const quote = (value: unknown) => `"${String(value ?? "").replaceAll('"', '""')}"`;
  expect(ams2TrackCatalog).toHaveLength(223);
  expect(ams2TrackCatalog.filter(track => track.geometryLayout)).toHaveLength(223);
  expect(csv[0]).toBe(fields.join(","));
  expect(csv.slice(1)).toEqual(ams2TrackCatalog.map(track => fields.map(field => quote(track[field])).join(",")));
});
