import { expect, test } from "bun:test";
import { parseIRacingActiveSvg } from "@raceiq/game-iracing/track-map-svg";
import { getIRacingTrack } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { computeOutlineLength, resolveIRacingProjection } from "@raceiq/tracks-catalogue/server";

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

const turnsSvg = `
  <svg viewBox="0 0 100 100">
    <text transform="matrix(1 0 0 1 92 10)">1</text>
    <text transform="matrix(1 0 0 1 92 90)">2</text>
    <text transform="matrix(1 0 0 1 50 106)">Main Straight</text>
  </svg>
`;

test("resolves exact layout projection in metres without changing source geometry", async () => {
  const map = parseIRacingActiveSvg(activeSvg, startFinishSvg, turnsSvg)!;
  const sourceStart = { ...map.points[0] };
  const projection = (await resolveIRacingProjection("18", map))!;
  expect(computeOutlineLength(projection.points)).toBeCloseTo(getIRacingTrack(18)!.lengthKm * 1000, 5);
  expect(projection.points.at(-1)).toEqual(projection.points[0]);
  expect(map.points[0]).toEqual(sourceStart);
  expect(projection.points[0].x).toBeGreaterThan(0);
  expect(await resolveIRacingProjection("99", map)).toBeNull();
  expect(await resolveIRacingProjection("18", { ...map, startFinishAligned: false })).toBeNull();
  expect(await resolveIRacingProjection("18", { ...map, forwardDirectionKnown: false })).toBeNull();
  expect(await resolveIRacingProjection("18", { ...map, points: [{ x: NaN, z: 0 }, { x: 1, z: 1 }] })).toBeNull();
  const alternate = (await resolveIRacingProjection("50", map))!;
  expect(computeOutlineLength(alternate.points)).toBeCloseTo(getIRacingTrack(50)!.lengthKm * 1000, 5);
  const projectedEdges = projection.boundaries!;
  expect(projectedEdges.leftEdge.at(-1)).toEqual(projectedEdges.leftEdge[0]);
  expect(projectedEdges.rightEdge.at(-1)).toEqual(projectedEdges.rightEdge[0]);
  expect((projectedEdges.leftEdge[0].x + projectedEdges.rightEdge[0].x) / 2).toBeCloseTo(projection.points[0].x);
  expect((projectedEdges.leftEdge[0].z + projectedEdges.rightEdge[0].z) / 2).toBeCloseTo(projection.points[0].z);
  expect((await resolveIRacingProjection("181", { ...map, ribbonEdges: null }))?.boundaries).toBeNull();
  expect((await resolveIRacingProjection("181", { ...map, ribbonEdges: { ...map.ribbonEdges!, leftEdge: [{ x: NaN, z: 0 }] } }))?.boundaries).toBeNull();
});
