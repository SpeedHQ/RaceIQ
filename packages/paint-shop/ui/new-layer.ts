import { m } from "@raceiq/client-platform/messages";
import type { NewPaintLayer, PaintSide, Placement } from "../contracts";

export type DrawnLayerKind = Exclude<NewPaintLayer["kind"], "image">;

function placement(side: PaintSide, width: number, height: number, mirror: Placement["mirror"]): Placement {
  const flank = side === "left" || side === "right";
  return { side, x: 0.5, y: flank ? 0.4 : 0.5, width, height, rotation: 0, mirror: flank ? mirror : "none" };
}

/** A layer to start from, on the side of the car the driver is looking at. */
export function newLayer(kind: DrawnLayerKind, side: PaintSide): NewPaintLayer {
  const look = { opacity: 1, finish: "gloss" as const };
  switch (kind) {
    case "stripe": return { ...look, kind, name: m.paint_shop_layer_stripe(), color: "#d11f2d", placement: placement(side, 1, 0.3, "exact") };
    case "shape": return { ...look, kind, name: m.paint_shop_layer_shape(), shape: "rectangle", color: "#d11f2d", placement: placement(side, 0.6, 0.4, "exact") };
    case "text": return { ...look, kind, name: m.paint_shop_layer_text(), text: "RaceIQ", color: "#111111", outline: null, placement: placement(side, 1.2, 0.25, "readable") };
    case "number": return { ...look, kind, name: m.paint_shop_layer_number(), number: "27", color: "#111111", plate: "#ffffff", placement: placement(side, 0.5, 0.5, "readable") };
  }
}

export function newImageLayer(image: { assetId: string; width: number; height: number }, side: PaintSide): NewPaintLayer {
  const scale = 0.6 / Math.max(image.width, image.height);
  const size = (pixels: number) => Math.max(0.01, pixels * scale);
  return {
    kind: "image", name: m.paint_shop_layer_image(), assetId: image.assetId, opacity: 1, finish: "gloss",
    placement: placement(side, size(image.width), size(image.height), "readable"),
  };
}
