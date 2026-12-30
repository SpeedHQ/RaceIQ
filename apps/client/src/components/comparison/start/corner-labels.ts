export interface MapPoint { x: number; y: number }

interface CornerValue {
  /** Where on the lap the corner is, from 0 to 1. */
  frac: number;
  text: string;
  /** Corners that matter most get their place first. */
  weight: number;
}

const CHAR_WIDTH = 7.2;
const LABEL_HEIGHT = 20;
const LABEL_GAP = 12;
const DISTANCES = [0, 8, 16, 26, 38];
const TURNS = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, Math.PI, 2.3, -2.3];

/** Evenly spaced points along an outline, from its first to its last point. */
export function samplesAlong(points: readonly MapPoint[], count: number): MapPoint[] {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) lengths.push(lengths[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y));
  const total = lengths[lengths.length - 1]!;
  let edge = 1;
  return Array.from({ length: count }, (_, index) => {
    const at = (index / (count - 1)) * total;
    while (edge < points.length - 1 && lengths[edge]! < at) edge++;
    const from = points[edge - 1]!, to = points[edge]!;
    const share = (at - lengths[edge - 1]!) / (lengths[edge]! - lengths[edge - 1]! || 1);
    return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
  });
}

function outwardAngle(road: readonly MapPoint[], index: number, center: MapPoint): number {
  const reach = Math.max(1, Math.round(road.length / 90));
  const at = road[index]!;
  const before = road[(index - reach + road.length) % road.length]!, after = road[(index + reach) % road.length]!;
  const x = at.x - (before.x + after.x) / 2, y = at.y - (before.y + after.y) / 2;
  return Math.hypot(x, y) < 0.4 ? Math.atan2(at.y - center.y, at.x - center.x) : Math.atan2(y, x);
}

/** A free place beside each corner, clear of the road, the edges and the other labels. Corners without room get none. */
export function placeCornerLabels(road: readonly MapPoint[], corners: readonly CornerValue[], width: number, height: number): (MapPoint | null)[] {
  const center = { x: road.reduce((sum, { x }) => sum + x, 0) / road.length, y: road.reduce((sum, { y }) => sum + y, 0) / road.length };
  const taken: (MapPoint & { width: number })[] = [];
  const places: (MapPoint | null)[] = corners.map(() => null);
  const isFree = (x: number, y: number, labelWidth: number) =>
    x - labelWidth / 2 >= 0 && x + labelWidth / 2 <= width && y - LABEL_HEIGHT / 2 >= 0 && y + LABEL_HEIGHT / 2 <= height
    && !taken.some((other) => Math.abs(other.x - x) < (other.width + labelWidth) / 2 && Math.abs(other.y - y) < LABEL_HEIGHT)
    && !road.some((point) => Math.abs(point.x - x) < labelWidth / 2 + 4 && Math.abs(point.y - y) < LABEL_HEIGHT / 2 + 3);
  const place = ({ frac, text }: CornerValue): MapPoint | null => {
    const index = Math.min(road.length - 1, Math.round(frac * (road.length - 1)));
    const labelWidth = text.length * CHAR_WIDTH;
    const angle = outwardAngle(road, index, center);
    for (const distance of DISTANCES) {
      for (const turn of TURNS) {
        const x = road[index]!.x + Math.cos(angle + turn) * (labelWidth / 2 + LABEL_GAP + distance);
        const y = road[index]!.y + Math.sin(angle + turn) * (LABEL_HEIGHT / 2 + LABEL_GAP + distance);
        if (!isFree(x, y, labelWidth)) continue;
        taken.push({ x, y, width: labelWidth });
        return { x, y };
      }
    }
    return null;
  };
  for (const index of corners.map((_, i) => i).sort((a, b) => corners[b]!.weight - corners[a]!.weight)) places[index] = place(corners[index]!);
  return places;
}
