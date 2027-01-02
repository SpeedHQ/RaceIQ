import { Vector3 } from "three";
import type { PaintDocument, PaintSide, PaintSurface } from "../../contracts";
import type { CreatePaintStage } from "../../ui/useCarStage";

/** A car 4 m long, 1.2 m high and 2 m wide with one flat panel on each flank. */
const surface: PaintSurface = {
  positions: new Float32Array([-1, 0, -1, 1, 0, -1, 0, 1.2, -1, -1, 0, 1, 1, 0, 1, 0, 1.2, 1]),
  normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
  uvs: new Float32Array(12),
  min: [-2, 0, -1],
  max: [2, 1.2, 1],
};

/** Stands in for the 3D car, which needs a graphics context. `point` is what a click on the car hits. */
export function fakeStage(point = new Vector3()) {
  const shown: PaintDocument[] = [];
  const turns: [left: number, up: number][] = [];
  const camera: { facing: PaintSide; works: boolean } = { facing: "left", works: true };
  let disposed = false;
  const createStage: CreatePaintStage = async () => ({
    surface,
    show: (design) => { shown.push(design); },
    facing: () => camera.facing,
    turn: (left, up) => { turns.push([left, up]); },
    pick: () => point,
    snapshot: async () => camera.works && !disposed ? new Blob([shown.at(-1)!.base.color], { type: "image/webp" }) : null,
    exportSheets: async () => {
      const painted = new Blob([shown.at(-1)!.base.color]);
      return { color: painted, roughness: painted, metalness: painted, clearcoat: painted };
    },
    dispose: () => { disposed = true; },
  });
  return { createStage, shown, turns, camera };
}
