import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { gameAssetsDir } from "@raceiq/shared/platform/runtime/data-paths";
import { loadAccSvgBoundaryByName } from "@raceiq/shared/racing/tracks/geometry/acc-svg";
import { loadNativeSvgBoundary } from "@raceiq/shared/racing/tracks/geometry/native-svg";
import type { Point, TrackBoundary } from "@raceiq/shared/racing/tracks/geometry/types";

type NativeSvgGame = "fm-2023" | "f1-2025" | "ac-evo";

/**
 * Contract D7: rotation is not normalized across games. Shared circuits are measured against ACC
 * (degrees rotating the game's centerline onto ACC's). Unlisted shared tracks must agree with ACC.
 * "layout-differs" marks tracks whose game layout is not the ACC layout, so no rotation is measurable.
 */
const ROTATION_VS_ACC: Record<NativeSvgGame, Record<string, number | "layout-differs">> = {
  "fm-2023": {
    "brands-hatch": -27.8,
    indianapolis: "layout-differs",
    kyalami: -5.8,
    spa: -42.9,
  },
  "f1-2025": { suzuka: -18.7 },
  "ac-evo": {},
};

const SAMPLES = 512;
const ANGLE_TOLERANCE_DEG = 5;
const MAX_MATCH_RMS_M = 20;

function trackSlugs(gameId: string): string[] {
  return readdirSync(resolve(gameAssetsDir(gameId), "tracks"))
    .filter((file) => file.endsWith(".track.svg"))
    .map((file) => file.slice(0, -".track.svg".length));
}

function resampleCenterLine(boundary: TrackBoundary): Point[] {
  const points = boundary.centerLine && boundary.centerLine.length > 10
    ? boundary.centerLine
    : boundary.leftEdge.map((point, index) => ({ x: (point.x + boundary.rightEdge[index]!.x) / 2, z: (point.z + boundary.rightEdge[index]!.z) / 2 }));
  const closed = [...points, points[0]!];
  const distance = [0];
  for (let index = 1; index < closed.length; index++) {
    distance.push(distance[index - 1]! + Math.hypot(closed[index]!.x - closed[index - 1]!.x, closed[index]!.z - closed[index - 1]!.z));
  }
  const total = distance[distance.length - 1]!;
  const samples: Point[] = [];
  let segment = 0;
  for (let sample = 0; sample < SAMPLES; sample++) {
    const target = (total * sample) / SAMPLES;
    while (distance[segment + 1]! < target) segment++;
    const span = distance[segment + 1]! - distance[segment]!;
    const t = span > 0 ? (target - distance[segment]!) / span : 0;
    const from = closed[segment]!;
    const to = closed[segment + 1]!;
    samples.push({ x: from.x + t * (to.x - from.x), z: from.z + t * (to.z - from.z) });
  }
  const meanX = samples.reduce((sum, point) => sum + point.x, 0) / SAMPLES;
  const meanZ = samples.reduce((sum, point) => sum + point.z, 0) / SAMPLES;
  return samples.map((point) => ({ x: point.x - meanX, z: point.z - meanZ }));
}

/** Best proper rotation of `source` onto `target` over every start offset and both traversal directions. */
function rotationOnto(target: Point[], source: Point[]): { degrees: number; rms: number } {
  let best = { degrees: 0, rms: Infinity };
  for (const candidate of [source, [...source].reverse()]) {
    for (let offset = 0; offset < SAMPLES; offset++) {
      let dot = 0;
      let cross = 0;
      for (let index = 0; index < SAMPLES; index++) {
        const p = target[index]!;
        const q = candidate[(index + offset) % SAMPLES]!;
        dot += q.x * p.x + q.z * p.z;
        cross += q.x * p.z - q.z * p.x;
      }
      const theta = Math.atan2(cross, dot);
      const cos = Math.cos(theta);
      const sin = Math.sin(theta);
      let squared = 0;
      for (let index = 0; index < SAMPLES; index++) {
        const p = target[index]!;
        const q = candidate[(index + offset) % SAMPLES]!;
        squared += (cos * q.x - sin * q.z - p.x) ** 2 + (sin * q.x + cos * q.z - p.z) ** 2;
      }
      const rms = Math.sqrt(squared / SAMPLES);
      if (rms < best.rms) best = { degrees: (theta * 180) / Math.PI, rms };
    }
  }
  return best;
}

function angleBetween(a: number, b: number): number {
  return Math.abs(((((a - b) % 360) + 540) % 360) - 180);
}

const accSlugs = trackSlugs("acc");

for (const gameId of Object.keys(ROTATION_VS_ACC) as NativeSvgGame[]) {
  const ledger = ROTATION_VS_ACC[gameId];
  const gameSlugs = trackSlugs(gameId);
  const shared = accSlugs.flatMap((accSlug) => {
    const gameSlug = gameSlugs.find((slug) => new RegExp(`^${accSlug}(-\\d+)?$`).test(slug));
    return gameSlug ? [{ accSlug, gameSlug }] : [];
  });

  describe(`${gameId} track rotation vs ACC`, () => {
    test("ledger lists only circuits shared with ACC", () => {
      const sharedSlugs = shared.map(({ accSlug }) => accSlug);
      expect(Object.keys(ledger).filter((slug) => !sharedSlugs.includes(slug))).toEqual([]);
    });

    for (const { accSlug, gameSlug } of shared) {
      const expected = ledger[accSlug] ?? 0;
      if (expected === "layout-differs") continue;
      test(`${accSlug} is ${expected}° from ACC`, () => {
        const acc = loadAccSvgBoundaryByName(accSlug);
        const game = loadNativeSvgBoundary(gameId, gameSlug);
        expect(acc).not.toBeNull();
        expect(game).not.toBeNull();
        const fit = rotationOnto(resampleCenterLine(acc!), resampleCenterLine(game!));
        expect(fit.rms).toBeLessThan(MAX_MATCH_RMS_M);
        expect(angleBetween(fit.degrees, expected)).toBeLessThan(ANGLE_TOLERANCE_DEG);
      });
    }
  });
}
