import { expect, test } from "bun:test";
import { getAcEvoLegacyOrdinalTracks } from "@raceiq/game-ac-evo-metadata/racing/tracks/catalogs/ac-evo";
import { acEvoTrackId } from "@raceiq/game-ac-evo-metadata/identity";
import { acEvoServerAdapter } from "@raceiq/game-ac-evo";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { resolveTrackBoundaryReference } from "@raceiq/backend-core/lap-analysis/insights";
import { registerServerGame } from "@raceiq/game-sdk/games/registry";
import { registerGame } from "@raceiq/shared/games/registry";
import { toVehicleOffset } from "@raceiq/shared/telemetry/world-frame";
import { TrackCorridorIndex } from "@raceiq/live-engineer-core/track-corridor";

initGameAdapters();
registerServerGame(acEvoServerAdapter);
registerGame(acEvoServerAdapter);

const LATERAL_SHARE_OF_WIDTH = 0.4;
const MIN_WIDTH_M = 3;
const SEPARATE_LAYER_STATIONS = 100;

// Where the layout crosses over itself (Suzuka) both layers share x/z and differ only in height, which telemetry x/z cannot tell apart.
const CELL_M = 40;
const cellOf = (value: number): number => Math.floor(value / CELL_M);
const cellKey = (ix: number, iz: number): number => ix * 200_003 + iz;

function layerCrossings(left: readonly { x: number; z: number }[], right: readonly { x: number; z: number }[]) {
  const cells = new Map<number, number[]>();
  for (const edge of [left, right]) {
    edge.forEach((p, i) => {
      const key = cellKey(cellOf(p.x), cellOf(p.z));
      const cell = cells.get(key);
      if (cell) cell.push(i);
      else cells.set(key, [i]);
    });
  }
  const points = [left, right];
  return (station: number, reachM: number): boolean => {
    const here = left[station]!;
    const span = Math.ceil(reachM / CELL_M);
    const hereX = cellOf(here.x);
    const hereZ = cellOf(here.z);
    for (let dx = -span; dx <= span; dx += 1) {
      for (let dz = -span; dz <= span; dz += 1) {
        for (const i of cells.get(cellKey(hereX + dx, hereZ + dz)) ?? []) {
          const apart = Math.abs(i - station);
          if (Math.min(apart, left.length - apart) <= SEPARATE_LAYER_STATIONS) continue;
          for (const edge of points) if (edge[i] && Math.hypot(edge[i]!.x - here.x, edge[i]!.z - here.z) <= reachM) return true;
        }
      }
    }
    return false;
  };
}

interface Failure { track: string; station: number; expected: string; got: string | undefined }

test("on every bundled AC Evo track a point 40% of the width to the driver's left or right reports that side, in both directions of travel", () => {
  const failures: Failure[] = [];
  let checked = 0;
  let tracks = 0;
  for (const track of getAcEvoLegacyOrdinalTracks().values()) {
    const id = acEvoTrackId(track.name, track.variant);
    const reference = resolveTrackBoundaryReference("ac-evo", id);
    if (reference.source !== "track-data") continue;
    const { leftEdge, rightEdge } = reference.corridor;
    const index = TrackCorridorIndex.build(leftEdge, rightEdge);
    if (!index) continue;
    tracks += 1;
    const crossesLayer = layerCrossings(leftEdge, rightEdge);
    for (let station = 0; station < leftEdge.length - 1; station += 1) {
      const a = leftEdge[station]!;
      const b = leftEdge[station + 1]!;
      const length = Math.hypot(b.x - a.x, b.z - a.z);
      if (length < 0.5) continue;
      const tangent = { x: (b.x - a.x) / length, z: (b.z - a.z) / length };
      const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
      const edge = index.locate(mid.x, mid.z, tangent.x, tangent.z);
      if (!edge || edge.widthM < MIN_WIDTH_M) continue;
      if (crossesLayer(station, edge.widthM * 3)) continue;
      const normals = [{ x: -tangent.z, z: tangent.x }, { x: tangent.z, z: -tangent.x }];
      const inside = normals
        .map((n) => ({ x: mid.x + n.x * edge.widthM / 2, z: mid.z + n.z * edge.widthM / 2 }))
        .map((c) => ({ ...c, fix: index.locate(c.x, c.z, tangent.x, tangent.z) }))
        .filter((c) => c.fix && c.fix.t > 0.25 && c.fix.t < 0.75)
        .sort((p, q) => Math.abs(p.fix!.t - 0.5) - Math.abs(q.fix!.t - 0.5))[0];
      if (!inside) continue;
      const cross = { x: inside.fix!.crossX, z: inside.fix!.crossZ };
      const offsetM = LATERAL_SHARE_OF_WIDTH * inside.fix!.widthM;
      for (const sign of [1, -1]) {
        const head = { x: tangent.x * sign, z: tangent.z * sign };
        const rightward = toVehicleOffset(cross.x, cross.z, head).rightM > 0 ? 1 : -1;
        const mirrored = index.mirroredFor(inside.x, inside.z, head.x, head.z);
        // One assertion after the loop: an expect() per station cost most of this file's time.
        if (mirrored === null) {
          failures.push({ track: id, station, expected: "a mirrored corridor", got: undefined });
          continue;
        }
        for (const [side, direction] of [["left", -1], ["right", 1]] as const) {
          const point = { x: inside.x + cross.x * rightward * direction * offsetM, z: inside.z + cross.z * rightward * direction * offsetM };
          const reading = index.measure(mirrored, [{ ...point, headX: head.x, headZ: head.z }]);
          if (!reading) continue;
          checked += 1;
          if (reading.side !== side) failures.push({ track: id, station, expected: side, got: reading.side });
        }
      }
    }
  }
  expect(tracks).toBeGreaterThan(0);
  expect(checked).toBeGreaterThan(0);
  expect(failures).toEqual([]);
});
