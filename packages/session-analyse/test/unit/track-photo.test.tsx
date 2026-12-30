import { expect, test } from "bun:test";
import { photoTransform } from "../../ui/time-loss/loss-map-geometry";

/** Where a world point on the picture lands on a map `mapWidth` pixels wide. */
function place(photo: Parameters<typeof photoTransform>[0], view: Parameters<typeof photoTransform>[1], point: { x: number; z: number }, mapWidth: number) {
  const [, left, top, scale] = photoTransform(photo, view).match(/translate\((.+)%, (.+)%\) scale\((.+)\)/)!.map(Number);
  const height = mapWidth * photo.height / photo.width;
  return {
    x: left / 100 * mapWidth + (point.x - photo.x + photo.width / 2) / photo.width * mapWidth * scale,
    y: top / 100 * height + (point.z - photo.z + photo.height / 2) / photo.height * height * scale,
  };
}

const photo = { x: -8, z: 22, width: 2240, height: 1260 };

test.each([
  ["the whole track", { x: 0, z: 0, width: 1800, height: 1008 }],
  ["a zoomed corner", { x: 310, z: -140, width: 180, height: 100.8 }],
  ["a map of another shape", { x: 5, z: 40, width: 900, height: 1200 }],
])("keeps the picture lined up with %s", (_, view) => {
  const mapWidth = 900;
  const mapHeight = mapWidth * view.height / view.width;
  const centre = place(photo, view, view, mapWidth);
  expect(centre.x).toBeCloseTo(mapWidth / 2, 3);
  expect(centre.y).toBeCloseTo(mapHeight / 2, 3);
  const corner = place(photo, view, { x: view.x + view.width / 2, z: view.z - view.height / 2 }, mapWidth);
  expect(corner.x).toBeCloseTo(mapWidth, 3);
  expect(corner.y).toBeCloseTo(0, 3);
});
