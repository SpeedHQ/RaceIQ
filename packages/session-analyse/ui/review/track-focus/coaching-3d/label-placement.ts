import { cheapestSpot, joinToAnchor, type LabelSpot, type PlacedLabel, type Rect, type ScreenPoint } from "../../../coaching/label-placement";
import type { SceneView } from "./camera-fit";

/** The point a label belongs to and the size of its box, in pixels. */
interface LabelAnchor extends Rect {
  visible: boolean;
}

const SIDEWAYS = [0, -0.7, 0.7, -1.15, 1.15, -1.8, 1.8];
const RISES = Array.from({ length: 18 }, (_, step) => 16 + step * 14);
const DROPS = RISES.slice(0, 6);
const BELOW_COST = 40;
const OFF_SCREEN_REACH = 20;
const OVERLAP_COST = 1e5;

const onScreen = ({ visible, x, y }: LabelAnchor, { width, height }: SceneView) =>
  visible && x >= -OFF_SCREEN_REACH && x <= width + OFF_SCREEN_REACH && y >= -OFF_SCREEN_REACH && y <= height + OFF_SCREEN_REACH;

function* spotsAboveAndBelow({ x, y, width, height }: Rect, view: SceneView): Generator<LabelSpot> {
  const { insets } = view;
  const heights = [
    ...RISES.map((rise) => ({ up: rise, cost: rise })),
    ...DROPS.map((drop) => ({ up: -drop - height, cost: BELOW_COST + drop })),
  ];
  for (const sideways of SIDEWAYS) {
    const left = Math.max(insets.left, Math.min(view.width - insets.right - width, x + (sideways - 0.5) * width));
    for (const { up, cost } of heights) {
      const top = Math.max(insets.top, Math.min(view.height - insets.bottom - height, y - up - height));
      yield { box: { x: left, y: top, width, height }, cost: cost + Math.abs(sideways) * 34 };
    }
  }
}

/** Places each label above its anchor, or below it when there is no room, clear of other labels first, then of other anchors, then of the road. */
export function placeSceneLabels(anchors: readonly LabelAnchor[], road: readonly ScreenPoint[], view: SceneView): (PlacedLabel | null)[] {
  const placed: (PlacedLabel | null)[] = anchors.map(() => null);
  const used: Rect[] = [];
  const shown = anchors
    .map((anchor, index) => ({ ...anchor, index }))
    .filter((anchor) => onScreen(anchor, view))
    .sort((a, b) => b.y - a.y);
  for (const label of shown) {
    const box = cheapestSpot(spotsAboveAndBelow(label, view), used, OVERLAP_COST, [
      { points: shown.filter((other) => other !== label), reachX: 4, reachY: 4, cost: 60 },
      { points: road, reachX: 14, reachY: 10, cost: 30 },
    ]);
    used.push(box);
    placed[label.index] = joinToAnchor(box, label, 8);
  }
  return placed;
}
