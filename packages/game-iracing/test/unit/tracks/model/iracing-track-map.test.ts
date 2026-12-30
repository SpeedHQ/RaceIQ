import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { getIRacingSvgTrackMap, IRACING_MAP_CACHE_VERSION, orientIRacingOvalMap } from "@raceiq/game-iracing/track-map";
import {
  alignIRacingAutoSegmentsToTurnLabels,
  parseIRacingActiveSvg,
  parseIRacingPitRoadSvg,
  parseIRacingTurnLabels,
} from "@raceiq/game-iracing/track-map-svg";
import { getAllIRacingTracks, getIRacingSharedTrackName, getIRacingTrack } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { iRacingTrackMapPath, parseIRacingTrackMap } from "@raceiq/game-iracing-metadata/racing/tracks/track-map-file";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";
import { loadLabelledSegments } from "@raceiq/shared/racing/tracks/storage/meta";
import type { NamedSegment } from "@raceiq/shared/racing/tracks/named-segments";

const activeSvg = `
  <svg viewBox="0 0 100 100">
    <path d="
      M0,0 L100,0 L100,100 L0,100 z
      M10,10 L10,90 L90,90 L90,10 z
    "/>
  </svg>
`;

const startFinishSvg = `
  <svg viewBox="0 0 100 100">
    <path d="M45,-4 L55,-4 L55,4 L45,4 z"/>
  </svg>
`;

const symbolStartFinishSvg = `
  <svg xmlns:xlink="http://www.w3.org/1999/xlink">
    <defs>
      <symbol id="Start_Finish_Line" viewBox="0 0 10 70"><rect width="10" height="70"/></symbol>
      <symbol id="Track_Direction" viewBox="0 0 10 10"><polygon points="0,0 10,5 0,10"/></symbol>
    </defs>
    <use width="100" height="40" transform="translate(95 95) rotate(-180)" xlink:href="#Track_Direction"/>
    <use width="10" height="70" transform="translate(55 22.4) rotate(-180) scale(1 .64)" xlink:href="#Start_Finish_Line"/>
  </svg>
`;

const turnsSvg = `
  <svg viewBox="0 0 100 100">
    <text transform="matrix(1 0 0 1 92 10)">1</text>
    <text transform="matrix(1 0 0 1 92 90)">2</text>
    <text transform="matrix(1 0 0 1 50 106)">Main Straight</text>
  </svg>
`;

const pitRoadSvg = `
  <svg viewBox="0 0 100 100">
    <path d="M10,20 L20,20 L20,25 L10,25 z"/>
    <path d="M30,40 L40,40 L40,45 L30,45 z"/>
  </svg>
`;

function nearestIndex(
  points: { x: number; z: number }[],
  target: { x: number; z: number },
): number {
  let bestIndex = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < points.length; index++) {
    const distance =
      (points[index].x - target.x) ** 2 +
      (points[index].z - target.z) ** 2;
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = index;
    }
  }
  return bestIndex;
}

describe("iRacing official SVG track maps", () => {
  test("turns the active ribbon into a start-aligned ordered centerline", () => {
    const map = parseIRacingActiveSvg(
      activeSvg,
      startFinishSvg,
      turnsSvg,
    );

    expect(map!.startFinishAligned).toBe(true);
    expect(Math.abs(map!.points[0].x - 50)).toBeLessThan(8);
    expect(map!.points[0].z).toBeLessThan(10);
    expect(map!.forwardDirectionKnown).toBe(true);
    expect(map!.labels.map((label) => label.text)).toEqual([
      "1",
      "2",
      "Main Straight",
    ]);

    const turn1 = map!.labels.find((label) => label.text === "1")!;
    const turn2 = map!.labels.find((label) => label.text === "2")!;
    expect(nearestIndex(map!.points, turn1)).toBeLessThan(
      nearestIndex(map!.points, turn2),
    );
    const edges = map!.ribbonEdges!;
    expect((edges.leftEdge[0].x + edges.rightEdge[0].x) / 2).toBeCloseTo(map!.points[0].x);
    expect((edges.leftEdge[0].z + edges.rightEdge[0].z) / 2).toBeCloseTo(map!.points[0].z);
    const forward = { x: map!.points[1].x - map!.points[0].x, z: map!.points[1].z - map!.points[0].z };
    const left = { x: edges.leftEdge[0].x - map!.points[0].x, z: edges.leftEdge[0].z - map!.points[0].z };
    expect(-forward.z * left.x + forward.x * left.z).toBeLessThan(0);
  });

  test("recognizes symbol-based official start-finish markers without treating direction arrows as markers", () => {
    const map = parseIRacingActiveSvg(activeSvg, symbolStartFinishSvg, turnsSvg)!;
    expect(map.startFinishAligned).toBe(true);
    expect(Math.abs(map.points[0].x - 50)).toBeLessThan(8);
    expect(map.points[0].z).toBeLessThan(10);
    const directionOnlySvg = symbolStartFinishSvg.replace(/<symbol id="Start_Finish_Line"[\s\S]*?<\/symbol>\s*/, "").replace(/<use width="10" height="70"[\s\S]*?<\/use>\s*/, "");
    expect(parseIRacingActiveSvg(activeSvg, directionOnlySvg, turnsSvg)?.startFinishAligned).toBe(false);
  });

  test.each([
    ["rotated rect", '<rect x="0" y="0" width="4" height="20" transform="translate(60 2) rotate(90)"/>'],
    ["line", '<line x1="50" y1="0" x2="50" y2="10"/>'],
  ])("starts the lap at a start-finish line drawn as a %s, not at the direction arrow", (_shape, line) => {
    const arrow = '<polygon points="90,85 95,95 85,95 90,85"/>';
    const map = parseIRacingActiveSvg(activeSvg, `<svg>${arrow}${line}</svg>`, turnsSvg)!;
    expect(map.startFinishAligned).toBe(true);
    expect(Math.abs(map.points[0].x - 50)).toBeLessThan(2);
    expect(map.points[0].z).toBeLessThan(10);
    expect(parseIRacingActiveSvg(activeSvg, `<svg>${arrow}</svg>`, turnsSvg)?.startFinishAligned).toBe(false);
  });

  test("fails closed when SVG lacks start-finish and forward-direction evidence", () => {
    const unmarked = parseIRacingActiveSvg(activeSvg);
    expect(unmarked?.startFinishAligned).toBe(false);
    expect(unmarked?.forwardDirectionKnown).toBe(false);
    const ambiguousTurns = turnsSvg.replace("1 92 90", "1 92 10");
    expect(parseIRacingActiveSvg(activeSvg, startFinishSvg, ambiguousTurns)?.forwardDirectionKnown).toBe(false);
  });

  test("follows a ribbon that is cut under a bridge once around instead of out and back", () => {
    const cut = '<svg><path d="M0,0 L400,0 L400,300 L0,300 L0,20 L10,20 L10,290 L390,290 L390,10 L0,10 z"/></svg>';
    const map = parseIRacingActiveSvg(cut, '<svg><line x1="200" y1="0" x2="200" y2="10"/></svg>')!;
    const quarter = map.points.length / 4;
    const [start, second, third, fourth] = [0, 1, 2, 3].map((part) => map.points[part * quarter]!);
    expect(Math.hypot(start!.x - 200, start!.z - 5)).toBeLessThan(10);
    expect(Math.hypot(third!.x - 200, third!.z - 295)).toBeLessThan(20);
    expect(Math.abs(second!.x - fourth!.x)).toBeGreaterThan(380);
    expect(map.ribbonEdges).not.toBeNull();
  });

  test.each([
    ["right end", "390,-10 398,0 390,10", 400],
    ["left end", "10,-10 2,0 10,10", 0],
  ])("runs a point-to-point route from the end with the direction arrow (%s)", (_end, arrow, startX) => {
    const route = '<svg><path d="M0,-4 L400,-4 L400,4 L0,4 z"/></svg>';
    const markers = `<svg><path d="M1,-9 L3,-9 L3,9 L1,9 z"/><path d="M397,-9 L399,-9 L399,9 L397,9 z"/><path d="M${arrow} z"/></svg>`;
    const map = parseIRacingActiveSvg(route, markers)!;
    expect(Math.abs(map.points[0]!.x - startX)).toBeLessThan(6);
    expect(Math.abs(map.points.at(-1)!.x - (400 - startX))).toBeLessThan(6);
    expect(map.forwardDirectionKnown).toBe(true);
  });

  test("keeps driving direction when the start line sits between turns 1 and 2", () => {
    const turns = `<svg>${[["1", 5, 5], ["2", 95, 5], ["3", 95, 95], ["4", 5, 95]].map(([text, x, y]) => `<text transform="matrix(1 0 0 1 ${x} ${y})">${text}</text>`).join("")}</svg>`;
    const map = parseIRacingActiveSvg(activeSvg, startFinishSvg, turns)!;
    const order = ["2", "3", "4", "1"].map((text) => nearestIndex(map.points, map.labels.find((label) => label.text === text)!));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  test("does not invent edges from a single contour and preserves handedness when reversing", () => {
    const single = parseIRacingActiveSvg('<svg><path d="M0,0 L100,0 L100,100 L0,100 z"/></svg>');
    expect(single?.ribbonEdges).toBeNull();
    const map = parseIRacingActiveSvg(activeSvg, startFinishSvg, turnsSvg)!;
    let area = 0;
    for (let index = 0; index < map.points.length; index++) {
      const point = map.points[index], next = map.points[(index + 1) % map.points.length];
      area += point.x * next.z - next.x * point.z;
    }
    const reversed = orientIRacingOvalMap(map, area > 0 ? "left" : "right");
    expect(reversed.points[0]).toEqual(map.points[0]);
    expect(reversed.points[1]).toEqual(map.points.at(-1)!);
    expect(reversed.ribbonEdges!.leftEdge[0]).toEqual(map.ribbonEdges!.rightEdge[0]);
    expect(reversed.ribbonEdges!.rightEdge[1]).toEqual(map.ribbonEdges!.leftEdge.at(-1)!);
  });

  const mapOf = (path: string) => parseIRacingActiveSvg(`<svg><path d="${path}"/></svg>`);

  test.each([
    ["relative lines and smooth cubic curves", "m0,0 h100 v60 c0,30 -10,40 -40,40 s-40,-10 -60,-40 z", "M0,0 L100,0 L100,60 C100,90 90,100 60,100 C30,100 20,90 0,60 z"],
    ["implicit lines and smooth quadratic curves", "m0,0 100,0 0,60 q0,40 -40,40 t-60,-40 z", "M0,0 L100,0 L100,60 Q100,100 60,100 Q20,100 0,60 z"],
    ["a smooth cubic curve after a line", "M0,0 H100 V60 S60,100 0,60 z", "M0,0 L100,0 L100,60 C100,60 60,100 0,60 z"],
    ["a smooth quadratic curve after a line", "M0,0 Q50,-20 100,0 V60 T0,60 z", "M0,0 Q50,-20 100,0 L100,60 Q100,60 0,60 z"],
    ["a relative arc", "M0,0 H100 V80 a20,20 0 0 1 -20,20 H0 z", "M0,0 L100,0 L100,80 A20,20 0 0 1 80,100 L0,100 z"],
  ])("reads the same map from %s as from the full path", (_shorthand, short, full) => {
    const map = mapOf(short);
    expect(map).not.toBeNull();
    expect(map).toEqual(mapOf(full));
  });

  test.each([
    ["has too few numbers", "L5"],
    ["is not supported", "X5,5 L9,9"],
  ])("keeps the map drawn before a path command that %s", (_problem, tail) => {
    const complete = "M0,0 L100,0 L100,100 L0,100 z";
    const map = mapOf(`${complete} ${tail}`);
    expect(map).not.toBeNull();
    expect(map).toEqual(mapOf(complete));
  });

  test("reads matrix-positioned official turn names", () => {
    expect(parseIRacingTurnLabels(turnsSvg)).toContainEqual({
      text: "Main Straight",
      x: 50,
      z: 106,
    });
  });

  test("splits one detected corner at official turn labels", () => {
    const points = Array.from({ length: 101 }, (_, index) => ({ x: index, z: 0 }));
    const segments: NamedSegment[] = [
      { type: "straight", name: "", startFrac: 0, endFrac: 0.2 },
      { type: "corner", name: "T1", direction: "left", startFrac: 0.2, endFrac: 0.8 },
      { type: "straight", name: "", startFrac: 0.8, endFrac: 1 },
    ];

    const aligned = alignIRacingAutoSegmentsToTurnLabels(segments, points, [
      { text: "3", x: 30, z: 5 },
      { text: "4", x: 70, z: 5 },
    ]);

    expect(aligned.map(({ type, name, number, startFrac, endFrac }) => ({
      type,
      name,
      number,
      startFrac,
      endFrac,
    }))).toEqual([
      { type: "straight", name: "", number: undefined, startFrac: 0, endFrac: 0.2 },
      { type: "corner", name: "T3", number: 3, startFrac: 0.2, endFrac: 0.5 },
      { type: "corner", name: "T4", number: 4, startFrac: 0.5, endFrac: 0.8 },
      { type: "straight", name: "", number: undefined, startFrac: 0.8, endFrac: 1 },
    ]);
  });

  test("keeps Lime Rock layouts exact and uses curated names only for exact aliases", () => {
    expect(getIRacingSharedTrackName(352)).toBe("lime-rock");
    expect(getIRacingSharedTrackName(353)).toBeUndefined();
    expect(getIRacingTrack(352)?.mapUrl).toContain(
      "352-limerock-2019-classic",
    );
    expect(getIRacingTrack(353)?.mapUrl).toContain(
      "353-limerock-2019-gp",
    );

    const roadAmerica = loadLabelledSegments(
      "road-america",
      "iracing",
    );
    expect(roadAmerica.some((segment) => segment.name === "The Kink")).toBe(
      true,
    );
    expect(
      roadAmerica.some((segment) => segment.name === "Canada Corner"),
    ).toBe(true);
  });

  test("reconstructs centerline from dashed pit-road markers", () => {
    expect(parseIRacingPitRoadSvg(pitRoadSvg)).toEqual([{
      kind: "pit-road",
      points: [{ x: 15, z: 22.5 }, { x: 35, z: 42.5 }],
    }]);
    expect(parseIRacingActiveSvg(activeSvg, startFinishSvg, turnsSvg, pitRoadSvg)?.pitLines)
      .toEqual(parseIRacingPitRoadSvg(pitRoadSvg));
  });

  test("bundles offline maps matched to each exact layout URL", () => {
    const tracks = getAllIRacingTracks();
    for (const track of tracks) {
      const path = iRacingTrackMapPath(resolve(gameCatalogDir("iracing"), "track-maps"), track.ordinal);
      const cached = parseIRacingTrackMap(readFileSync(path, "utf8"));
      expect(cached?.version).toBe(IRACING_MAP_CACHE_VERSION);
      expect(cached?.mapUrl).toBe(track.mapUrl);
      expect(cached?.points.length).toBeGreaterThanOrEqual(20);
      expect(Array.isArray(cached?.pitLines)).toBe(true);
    }
  });

  test("keeps the bundled map when the network answers with a non-SVG page", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = Object.assign(async () => new Response("<html><body>proxy</body></html>"), { preconnect: originalFetch.preconnect });
    try {
      const map = await getIRacingSvgTrackMap(515);
      expect(map?.points.length).toBeGreaterThanOrEqual(20);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("normalizes oval orientation without changing pit lines", () => {
    const map = {
      points: [{ x: 0, z: 0 }, { x: 1, z: 0 }, { x: 1, z: 1 }, { x: 0, z: 1 }],
      labels: [],
      pitLines: [{ kind: "pit-road" as const, points: [{ x: 2, z: 2 }, { x: 3, z: 2 }] }],
      startFinishAligned: true,
      forwardDirectionKnown: false,
      ribbonEdges: null,
    };
    expect(orientIRacingOvalMap(map, "right").points).toEqual(map.points);
    expect(orientIRacingOvalMap(map, "left").points).toEqual([map.points[0], map.points[3], map.points[2], map.points[1]]);
    expect(orientIRacingOvalMap(map, "right").pitLines).toEqual(map.pitLines);
    expect(orientIRacingOvalMap(map, "left").forwardDirectionKnown).toBe(true);
  });
});
