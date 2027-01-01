import type { PaintLayer } from "../../contracts";

const LONG_EDGE = 1024;
const FONT = '900 100px "Arial Black", Arial, sans-serif';

function fitText(context: CanvasRenderingContext2D, text: string, width: number, height: number, fill: string, outline: string | null): void {
  context.font = FONT;
  const metrics = context.measureText(text);
  const textHeight = metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent;
  const border = outline ? 12 : 0;
  const scale = Math.min(width / (metrics.width + border * 2), height / (textHeight + border * 2));
  context.translate(width / 2, height / 2);
  context.scale(scale, scale);
  const x = -metrics.width / 2;
  const y = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  if (outline) {
    context.strokeStyle = outline;
    context.lineWidth = border * 2;
    context.lineJoin = "round";
    context.strokeText(text, x, y);
  }
  context.fillStyle = fill;
  context.fillText(text, x, y);
}

function outlineShape(context: CanvasRenderingContext2D, shape: Extract<PaintLayer, { kind: "shape" }>["shape"], width: number, height: number): void {
  context.beginPath();
  if (shape === "rectangle") context.rect(0, 0, width, height);
  else if (shape === "ellipse") context.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
  else {
    const points = shape === "triangle"
      ? [[0, 1], [0.5, 0], [1, 1]]
      : [[0, 0], [0.6, 0], [1, 0.5], [0.6, 1], [0, 1], [0.4, 0.5]];
    points.forEach(([x, y]) => context.lineTo(x! * width, y! * height));
    context.closePath();
  }
}

/** Draws a layer's artwork on its own; a stripe has none because it is a plain colour. */
export function drawLayerPicture(layer: PaintLayer, image?: CanvasImageSource): HTMLCanvasElement | null {
  if (layer.kind === "stripe") return null;
  const { width, height } = layer.placement;
  const scale = LONG_EDGE / Math.max(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d")!;
  if (layer.kind === "image") {
    if (image) context.drawImage(image, 0, 0, canvas.width, canvas.height);
  } else if (layer.kind === "shape") {
    outlineShape(context, layer.shape, canvas.width, canvas.height);
    context.fillStyle = layer.color;
    context.fill();
  } else if (layer.kind === "text") {
    fitText(context, layer.text, canvas.width, canvas.height, layer.color, layer.outline);
  } else {
    if (layer.plate) {
      outlineShape(context, "ellipse", canvas.width, canvas.height);
      context.fillStyle = layer.plate;
      context.fill();
    }
    const inset = layer.plate ? 0.6 : 1;
    context.translate(canvas.width * (1 - inset) / 2, canvas.height * (1 - inset) / 2);
    fitText(context, layer.number, canvas.width * inset, canvas.height * inset, layer.color, null);
  }
  return canvas;
}
