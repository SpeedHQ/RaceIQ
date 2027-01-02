import { eachTriangleCell, type PaintSurface, type Vec3 } from "../contracts";

const GRID = 256;
/** Two places on the body further apart than this are different panels, not two faces of one. */
const SAME_PLACE = 0.05;
const INSIDE = 1e-6;

const sheetSpan = (first: number, last: number) => [first, Math.min(first + GRID - 1, last)] as const;

/** Visits every sheet cell a triangle paints with the place on the body it paints there. */
function scanSheet({ positions, uvs }: PaintSurface, visit: (cell: number, place: Vec3) => void): void {
  const sheetPoint = (corner: number) => [uvs[corner * 2]! * GRID, uvs[corner * 2 + 1]! * GRID] as const;
  for (let corner = 0; corner < uvs.length / 2; corner += 3) {
    eachTriangleCell(sheetPoint(corner), sheetPoint(corner + 1), sheetPoint(corner + 2), sheetSpan, (x, y, wb, wc) => {
      const wa = 1 - wb - wc;
      // A cell on a shared edge belongs to neither triangle, so neighbours never count as overlap.
      if (wa < INSIDE || wb < INSIDE || wc < INSIDE) return;
      const at = (axis: number) => positions[corner * 3 + axis]! * wa + positions[corner * 3 + 3 + axis]! * wb + positions[corner * 3 + 6 + axis]! * wc;
      visit((y & GRID - 1) * GRID + (x & GRID - 1), [at(0), at(1), at(2)]);
    });
  }
}

/** The share of the livery sheet that paints more than one place on the car, 0 to 1. */
export function sheetOverlap(surface: PaintSurface): number {
  const places = new Float32Array(GRID * GRID * 3).fill(NaN);
  const repeated = new Uint8Array(GRID * GRID);
  let covered = 0;
  let overlapping = 0;
  scanSheet(surface, (cell, place) => {
    if (Number.isNaN(places[cell * 3]!)) {
      places.set(place, cell * 3);
      covered++;
    } else if (!repeated[cell] && Math.hypot(...place.map((value, axis) => value - places[cell * 3 + axis]!)) > SAME_PLACE) {
      repeated[cell] = 1;
      overlapping++;
    }
  });
  return covered ? overlapping / covered : 0;
}
