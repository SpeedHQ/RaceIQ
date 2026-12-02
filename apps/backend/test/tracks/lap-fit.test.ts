import { expect, test } from "bun:test";
import { fitLapToTrack } from "@raceiq/backend-core/tracks/calibration";

type Point = { x: number; z: number };

function stadium(count = 400, straightLength = 200, radius = 20): Point[] {
  const turnLength = Math.PI * radius;
  const totalLength = 2 * straightLength + 2 * turnLength;
  return Array.from({ length: count }, (_, i) => {
    const distance = i / (count - 1) * totalLength;
    if (distance < straightLength) {
      return { x: -straightLength / 2 + distance, z: -radius };
    }
    if (distance < straightLength + turnLength) {
      const angle = -Math.PI / 2 + (distance - straightLength) / radius;
      return { x: straightLength / 2 + Math.cos(angle) * radius, z: Math.sin(angle) * radius };
    }
    if (distance < 2 * straightLength + turnLength) {
      return { x: straightLength / 2 - (distance - straightLength - turnLength), z: radius };
    }
    const angle = Math.PI / 2 + (distance - 2 * straightLength - turnLength) / radius;
    return { x: -straightLength / 2 + Math.cos(angle) * radius, z: Math.sin(angle) * radius };
  });
}

test("fits a lap that starts at a cyclic track offset", () => {
  const outline = stadium(400);
  const offset = 73;
  const scale = 1.25;
  const rotation = 0.35;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const positions = Array.from({ length: 180 }, (_, i) => {
    const point = outline[(offset + i * 2) % (outline.length - 1)]!;
    return { x: scale * (cos * point.x - sin * point.z) + 400, z: scale * (sin * point.x + cos * point.z) - 200 };
  });
  const result = fitLapToTrack(positions, outline);
  expect(result).not.toBeNull();
  expect(result!.rmse).toBeLessThan(5);
});
