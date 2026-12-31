export interface ScreenPoint { x: number; y: number }
export interface Rect extends ScreenPoint { width: number; height: number }
/** Where a label goes, and where its line to the anchor ends. */
export interface PlacedLabel extends ScreenPoint { endX: number; endY: number }
/** A place a label could take, with what its distance from the anchor costs. */
export interface LabelSpot { box: Rect; cost: number }
/** Points a label should stay clear of, and what each one costs when it is within reach. */
interface Obstacle { points: readonly ScreenPoint[]; reachX: number; reachY: number; cost: number }

const LABEL_GAP = 6;
const DISTANCES = [16, 34, 56, 82, 112, 150];
const DIRECTIONS = 16;
const EDGE_GAP = 8;
const OUTSIDE_COST = 1e5;
const OVERLAP_COST = 1e4;
const ANCHOR_COST = 900;
const TRACK_COST = 30;

const inside = ({ x, y }: ScreenPoint, rect: Rect, reachX: number, reachY: number) =>
  x > rect.x - reachX && x < rect.x + rect.width + reachX && y > rect.y - reachY && y < rect.y + rect.height + reachY;

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width + LABEL_GAP && a.x + a.width + LABEL_GAP > b.x && a.y < b.y + b.height + LABEL_GAP && a.y + a.height + LABEL_GAP > b.y;

function obstacleCost(box: Rect, obstacles: readonly Obstacle[]): number {
  let total = 0;
  for (const { points, reachX, reachY, cost } of obstacles) {
    for (const point of points) if (inside(point, box, reachX, reachY)) total += cost;
  }
  return total;
}

/** The cheapest spot for a label that keeps off the labels in `used` first, then off the obstacles. */
export function cheapestSpot(spots: Iterable<LabelSpot>, used: readonly Rect[], overlapCost: number, obstacles: readonly Obstacle[]): Rect {
  let best: Rect | undefined;
  let bestCost = Infinity;
  for (const spot of spots) {
    let cost = spot.cost;
    for (const rect of used) if (overlaps(spot.box, rect)) cost += overlapCost;
    if (cost >= bestCost) continue;
    cost += obstacleCost(spot.box, obstacles);
    if (cost < bestCost) {
      best = spot.box;
      bestCost = cost;
    }
  }
  return best!;
}

/** The label at `box`, joined to its anchor at the nearest point of the box, at least `insetX` from its sides. */
export const joinToAnchor = ({ x, y, width, height }: Rect, anchor: ScreenPoint, insetX: number): PlacedLabel => ({
  x, y,
  endX: Math.max(x + insetX, Math.min(x + width - insetX, anchor.x)),
  endY: Math.max(y, Math.min(y + height, anchor.y)),
});

function* spotsAround(anchor: ScreenPoint, size: { width: number; height: number }, area: { width: number; height: number }): Generator<LabelSpot> {
  for (const distance of DISTANCES) {
    for (let step = 0; step < DIRECTIONS; step++) {
      const angle = (step * 2 * Math.PI) / DIRECTIONS;
      const x = anchor.x + Math.cos(angle) * (distance + size.width / 2) - size.width / 2;
      const y = anchor.y + Math.sin(angle) * (distance + size.height / 2) - size.height / 2;
      const outside = x < EDGE_GAP || y < EDGE_GAP || x + size.width > area.width - EDGE_GAP || y + size.height > area.height - EDGE_GAP;
      yield { box: { x, y, ...size }, cost: distance * 1.2 + (outside ? OUTSIDE_COST : 0) };
    }
  }
}

/** Puts each label close to its anchor, clear of the track, the other anchors, earlier labels and `taken`. */
export function placeLabels({ anchors, sizes, track, taken, width, height }: {
  anchors: readonly ScreenPoint[];
  sizes: readonly { width: number; height: number }[];
  track: readonly ScreenPoint[];
  taken: readonly Rect[];
  width: number;
  height: number;
}): PlacedLabel[] {
  const used = [...taken];
  const obstacles = [
    { points: anchors, reachX: 12, reachY: 12, cost: ANCHOR_COST },
    { points: track, reachX: 9, reachY: 9, cost: TRACK_COST },
  ];
  return anchors.map((anchor, index) => {
    const box = cheapestSpot(spotsAround(anchor, sizes[index]!, { width, height }), used, OVERLAP_COST, obstacles);
    used.push(box);
    return joinToAnchor(box, anchor, 0);
  });
}
