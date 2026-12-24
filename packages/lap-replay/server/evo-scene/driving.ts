import type { TrackScene } from "./layouts";
import type { MeshBounds } from "./mesh";
import { block, fields } from "./scene-wire";

const bucketSize = 64;

export function forEachDrivingPoint(spline: Buffer, path: string, visit: (x: number, y: number, z: number) => void): number {
  let count = 0;
  for (const [, sample] of fields(spline, 2, 1)) {
    const point = block(sample, 1);
    if (!point) continue;
    let x = 0, y = 0, z = 0;
    for (const [axis, value] of fields(point, 5, 1, 2, 3)) {
      if (axis === 1) x = value.readFloatLE();
      else if (axis === 2) y = value.readFloatLE();
      else z = value.readFloatLE();
    }
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error(`Invalid EVO driving sample: ${path}`);
    visit(x, y, z);
    count++;
  }
  return count;
}

/** Spatial index over driving samples; `near` asks whether a world-space box lies within a margin of any sample. */
export function createCorridor() {
  const buckets = new Map<string, number[]>();
  let firstX = Infinity, firstZ = Infinity, lastX = -Infinity, lastZ = -Infinity;

  return {
    add(x: number, y: number, z: number) {
      const bx = Math.floor(x / bucketSize), bz = Math.floor(z / bucketSize);
      firstX = Math.min(firstX, bx); firstZ = Math.min(firstZ, bz);
      lastX = Math.max(lastX, bx); lastZ = Math.max(lastZ, bz);
      const key = `${bx},${bz}`;
      let points = buckets.get(key);
      if (!points) buckets.set(key, points = []);
      points.push(x, y, z);
    },
    near([x0, y0, z0, x1, y1, z1]: MeshBounds, horizontal: number, vertical: number): boolean {
      x0 -= horizontal; y0 -= vertical; z0 -= horizontal;
      x1 += horizontal; y1 += vertical; z1 += horizontal;
      const minX = Math.max(firstX, Math.floor(x0 / bucketSize)), minZ = Math.max(firstZ, Math.floor(z0 / bucketSize));
      const maxX = Math.min(lastX, Math.floor(x1 / bucketSize)), maxZ = Math.min(lastZ, Math.floor(z1 / bucketSize));
      for (let bx = minX; bx <= maxX; bx++) {
        for (let bz = minZ; bz <= maxZ; bz++) {
          const points = buckets.get(`${bx},${bz}`);
          if (!points) continue;
          for (let index = 0; index < points.length; index += 3) {
            const x = points[index]!, y = points[index + 1]!, z = points[index + 2]!;
            if (x0 <= x && x <= x1 && y0 <= y && y <= y1 && z0 <= z && z <= z1) return true;
          }
        }
      }
      return false;
    },
  };
}

export function drivingCorridor(read: (path: string) => Buffer, scene: Pick<TrackScene, "idealLine" | "pitLane">) {
  const corridor = createCorridor();

  function add(path: string): number {
    // First AI spline contains the authored world-space samples; later fields are training data.
    const spline = block(read(path), 1);
    if (!spline) return 0;
    return forEachDrivingPoint(spline, path, corridor.add);
  }

  if (add(scene.idealLine) < 2) throw new Error(`Missing EVO driving samples: ${scene.idealLine}`);
  if (scene.pitLane) add(scene.pitLane);
  return corridor;
}
