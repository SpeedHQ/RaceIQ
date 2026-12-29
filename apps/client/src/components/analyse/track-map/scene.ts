import { DEFAULT_CANVAS_PIXEL_AREA, syncCanvasSize } from "@raceiq/client-platform/canvas/canvas-size";
import { getSemanticCanvasContext } from "@raceiq/scene-3d/rendering/css-canvas";
interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}
interface PathCommand { kind: "stroke" | "fill"; path: Path2D; bounds: Bounds; color: string; alpha: number; width: number; cap: CanvasLineCap; join: CanvasLineJoin; dash: number[] }
interface TextCommand { kind: "text"; text: string; x: number; y: number; bounds: Bounds; color: string; alpha: number; font: string; align: CanvasTextAlign; baseline: CanvasTextBaseline }
type SceneCommand = PathCommand | TextCommand;

function isOutsideView(bounds: Bounds, minX: number, minY: number, maxX: number, maxY: number, scaleX: number, scaleY: number): boolean {
  return bounds.maxX * scaleX < minX || bounds.minX * scaleX > maxX || bounds.maxY * scaleY < minY || bounds.minY * scaleY > maxY;
}

function isSameDash(previous: number[] | undefined, next: number[]): boolean {
  if (previous === next) return true;
  if (!previous || previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i++) if (previous[i] !== next[i]) return false;
  return true;
}

/** Sets only what differs from the previous drawn path: every context write resolves theme values. */
function applyLineStyle(ctx: CanvasRenderingContext2D, command: PathCommand, previous: PathCommand | null): void {
  if (previous?.width !== command.width) ctx.lineWidth = command.width;
  if (previous?.cap !== command.cap) ctx.lineCap = command.cap;
  if (previous?.join !== command.join) ctx.lineJoin = command.join;
}

function applyStrokeStyle(ctx: CanvasRenderingContext2D, setLineDash: CanvasRenderingContext2D["setLineDash"], command: PathCommand, previous: PathCommand | null): void {
  if (previous?.color !== command.color) ctx.strokeStyle = command.color;
  if (!isSameDash(previous?.dash, command.dash)) setLineDash(command.dash);
}

function applyTextStyle(ctx: CanvasRenderingContext2D, command: TextCommand, previous: TextCommand | null): void {
  if (previous?.font !== command.font) ctx.font = command.font;
  if (previous?.align !== command.align) ctx.textAlign = command.align;
  if (previous?.baseline !== command.baseline) ctx.textBaseline = command.baseline;
}

export class SceneBuilder {
  private raster: HTMLCanvasElement | null = null;
  private rasterWidth = 0;
  private rasterHeight = 0;
  private commands: SceneCommand[] = [];
  // Every prepared path starts with beginPath; this declaration emits no allocation.
  declare private path: Path2D;
  private minX = Infinity;
  private minY = Infinity;
  private maxX = -Infinity;
  private maxY = -Infinity;
  strokeStyle: CanvasRenderingContext2D["strokeStyle"] = "var(--track-outline)";
  fillStyle: CanvasRenderingContext2D["fillStyle"] = "var(--track-label-text)";
  lineWidth = 1;
  lineCap: CanvasLineCap = "butt";
  lineJoin: CanvasLineJoin = "miter";
  globalAlpha = 1;
  font = "var(--font-weight-bold) var(--text-app-micro) var(--font-mono)";
  textAlign: CanvasTextAlign = "start";
  textBaseline: CanvasTextBaseline = "alphabetic";
  private dash: number[] = [];

  private readonly metrics: CanvasRenderingContext2D;
  constructor(metrics: CanvasRenderingContext2D, previousScene?: SceneBuilder | null) {
    this.metrics = metrics;
    this.raster = previousScene?.raster ?? null;
    this.rasterWidth = previousScene?.rasterWidth ?? 0;
    this.rasterHeight = previousScene?.rasterHeight ?? 0;
  }
  beginPath(): void {
    this.path = new Path2D();
    this.minX = Infinity;
    this.minY = Infinity;
    this.maxX = -Infinity;
    this.maxY = -Infinity;
  }
  moveTo(x: number, y: number): void {
    this.path.moveTo(x, y);
    this.extendBounds(x, y);
  }
  lineTo(x: number, y: number): void {
    this.path.lineTo(x, y);
    this.extendBounds(x, y);
  }
  closePath(): void {
    this.path.closePath();
  }
  arc(x: number, y: number, radius: number, start: number, end: number): void {
    this.path.arc(x, y, radius, start, end);
    this.extendBounds(x - radius, y - radius);
    this.extendBounds(x + radius, y + radius);
  }
  roundRect(x: number, y: number, width: number, height: number, radii?: number | DOMPointInit | (number | DOMPointInit)[]): void {
    this.path.roundRect(x, y, width, height, radii);
    this.extendBounds(x, y);
    this.extendBounds(x + width, y + height);
  }
  // fallow-ignore-next-line unused-class-member -- drawPitLines calls this through its CanvasRenderingContext2D parameter type
  setLineDash(dash: number[]): void {
    this.dash = dash;
  }
  measureText(text: string): TextMetrics {
    this.metrics.font = this.font;
    return this.metrics.measureText(text);
  }
  stroke(): void {
    this.record("stroke");
  }
  fill(): void {
    this.record("fill");
  }
  fillText(text: string, x: number, y: number): void {
    this.metrics.font = this.font;
    const width = this.metrics.measureText(text).width;
    const left = this.textAlign === "center" ? x - width / 2 : this.textAlign === "right" || this.textAlign === "end" ? x - width : x;
    this.commands.push({
      kind: "text",
      text,
      x,
      y,
      bounds: { minX: left - 2, maxX: left + width + 2, minY: y - 64, maxY: y + 16 },
      color: String(this.fillStyle),
      alpha: this.globalAlpha,
      font: this.font,
      align: this.textAlign,
      baseline: this.textBaseline,
    });
  }
  private extendBounds(x: number, y: number): void {
    this.minX = Math.min(this.minX, x);
    this.minY = Math.min(this.minY, y);
    this.maxX = Math.max(this.maxX, x);
    this.maxY = Math.max(this.maxY, y);
  }
  private record(kind: "stroke" | "fill"): void {
    if (this.minX === Infinity) return;
    const pad = kind === "stroke" ? this.lineWidth * 10 + 2 : 2;
    this.commands.push({
      kind,
      path: this.path,
      bounds: { minX: this.minX - pad, minY: this.minY - pad, maxX: this.maxX + pad, maxY: this.maxY + pad },
      color: String(kind === "stroke" ? this.strokeStyle : this.fillStyle),
      alpha: this.globalAlpha,
      width: this.lineWidth,
      cap: this.lineCap,
      join: this.lineJoin,
      dash: this.dash,
    });
  }
  cacheNativeRaster(width: number, height: number, dpr: number): void {
    const reusable = this.raster;
    this.raster = null;
    this.rasterWidth = 0;
    this.rasterHeight = 0;
    const backingWidth = Math.floor(width * dpr);
    const backingHeight = Math.floor(height * dpr);
    // Admit raster only at requested display density; vector fallback must never be undersampled.
    if (backingWidth < 1 || backingHeight < 1 || backingWidth * backingHeight > DEFAULT_CANVAS_PIXEL_AREA) return;
    const canvas = reusable ?? document.createElement("canvas");
    syncCanvasSize(canvas, width, height, dpr, false);
    if (canvas.width !== backingWidth || canvas.height !== backingHeight) return;
    const ctx = getSemanticCanvasContext(canvas);
    if (!ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
    this.render(ctx, 0, 0, width, height);
    this.raster = canvas;
    this.rasterWidth = width;
    this.rasterHeight = height;
  }
  renderView(ctx: CanvasRenderingContext2D, minX: number, minY: number, maxX: number, maxY: number): void {
    if (this.raster) ctx.drawImage(this.raster, 0, 0, this.raster.width, this.raster.height, 0, 0, this.rasterWidth, this.rasterHeight);
    else this.render(ctx, minX, minY, maxX, maxY);
  }
  render(ctx: CanvasRenderingContext2D, minX: number, minY: number, maxX: number, maxY: number, scaleX = 1, scaleY = 1): void {
    const save = ctx.save;
    // Context bridge binds methods on access; cache bound methods once, not once per command.
    const restore = ctx.restore;
    const stroke = ctx.stroke;
    const fill = ctx.fill;
    const fillText = ctx.fillText;
    const setLineDash = ctx.setLineDash;
    let alpha = -1;
    let fillColor: string | null = null;
    let lastPath: PathCommand | null = null;
    let lastStroke: PathCommand | null = null;
    let lastText: TextCommand | null = null;
    save();
    for (const command of this.commands) {
      if (isOutsideView(command.bounds, minX, minY, maxX, maxY, scaleX, scaleY)) continue;
      if (alpha !== command.alpha) {
        ctx.globalAlpha = command.alpha;
        alpha = command.alpha;
      }
      if (command.kind !== "text") {
        applyLineStyle(ctx, command, lastPath);
        lastPath = command;
      }
      if (command.kind === "stroke") {
        applyStrokeStyle(ctx, setLineDash, command, lastStroke);
        stroke(command.path);
        lastStroke = command;
        continue;
      }
      if (fillColor !== command.color) {
        ctx.fillStyle = command.color;
        fillColor = command.color;
      }
      if (command.kind === "text") {
        applyTextStyle(ctx, command, lastText);
        fillText(command.text, command.x, command.y);
        lastText = command;
      } else fill(command.path);
    }
    restore();
  }
}
