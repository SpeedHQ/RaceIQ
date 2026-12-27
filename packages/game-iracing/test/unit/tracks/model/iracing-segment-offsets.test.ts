import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { iracingServerAdapter } from "@raceiq/game-iracing";
import { getIRacingSharedTrackName } from "@raceiq/game-iracing-metadata/racing/tracks/catalogs/iracing";
import { iRacingTrackMapPath, parseIRacingTrackMap } from "@raceiq/game-iracing-metadata/racing/tracks/track-map-file";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { loadTrackSegments } from "@raceiq/game-sdk/tracks/segments";
import { gameCatalogDir } from "@raceiq/shared/platform/runtime/data-paths";

registerServerGame(iracingServerAdapter);

/** Share of corners that contain the turn number iRacing prints on its own map. */
function labelsInsideCorners(ordinal: number): number {
  const path = iRacingTrackMapPath(resolve(gameCatalogDir("iracing"), "track-maps"), ordinal);
  const { points, labels } = parseIRacingTrackMap(readFileSync(path, "utf8"))!;
  const labelFraction = new Map(labels.map((label) => {
    const distances = points.map((point) => Math.hypot(point.x - label.x, point.z - label.z));
    return [Number(label.text), distances.indexOf(Math.min(...distances)) / points.length];
  }));
  const inside = loadTrackSegments(getIRacingSharedTrackName(ordinal)!, "iracing", String(ordinal)).flatMap((segment) => {
    const label = segment.number === undefined ? undefined : labelFraction.get(segment.number);
    return label === undefined ? [] : [label >= segment.startFrac && label <= segment.endFrac];
  });
  expect(inside.length).toBeGreaterThan(4);
  return inside.filter(Boolean).length / inside.length;
}

test.each([
  [44, "legacy Silverstone National"],
  [168, "Suzuka"],
  [229, "Circuit of the Americas"],
  [239, "Monza"],
  [259, "Nürburgring Sprint"],
  [343, "Silverstone National"],
  [444, "Fuji"],
  [524, "Spa Classic Pits"],
  [539, "Miami"],
  [572, "Mexico City"],
])("corners of layout %p (%s) sit at iRacing's own turn numbers", (ordinal) => {
  expect(labelsInsideCorners(ordinal)).toBeGreaterThan(0.7);
});

test("layouts sharing a circuit keep their own lap start", () => {
  const firstCorner = (ordinal: string) => loadTrackSegments("nurburgring-nord", "iracing", ordinal).find((segment) => segment.number === 1)!.startFrac;
  expect(firstCorner("253") - firstCorner("249")).toBeCloseTo(0.043, 2);
});
