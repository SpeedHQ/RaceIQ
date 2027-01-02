type Corner = readonly [x: number, y: number, ...rest: number[]];
type CellSpan = readonly [first: number, last: number];

/** Visits each grid cell in a triangle's bounds with the weights of `b` and `c` at its centre; `span` limits both axes. */
export function eachTriangleCell(
  a: Corner, b: Corner, c: Corner,
  span: (first: number, last: number) => CellSpan,
  visit: (x: number, y: number, weightB: number, weightC: number) => void,
): void {
  const [ax, ay] = a;
  const [bx, by] = b;
  const [cx, cy] = c;
  const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (!area) return;
  const [firstX, lastX] = span(Math.floor(Math.min(ax, bx, cx)), Math.floor(Math.max(ax, bx, cx)));
  const [firstY, lastY] = span(Math.floor(Math.min(ay, by, cy)), Math.floor(Math.max(ay, by, cy)));
  for (let y = firstY; y <= lastY; y++) {
    for (let x = firstX; x <= lastX; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const weightB = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) / area;
      const weightC = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) / area;
      visit(x, y, weightB, weightC);
    }
  }
}
