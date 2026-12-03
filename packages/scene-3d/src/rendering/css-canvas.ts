import { resolveCssColor, resolveCssFont } from "./css-values";

type SemanticContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const semanticCanvasContexts = new WeakMap<SemanticContext, SemanticContext>();

/**
 * Resolve CSS values for DOM canvases and themed replay-worker sprites.
 */
export function getSemanticCanvasContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null;
export function getSemanticCanvasContext(canvas: OffscreenCanvas): OffscreenCanvasRenderingContext2D | null;
export function getSemanticCanvasContext(canvas: HTMLCanvasElement | OffscreenCanvas): SemanticContext | null;
export function getSemanticCanvasContext(canvas: HTMLCanvasElement | OffscreenCanvas): SemanticContext | null {
  const context = canvas.getContext("2d");
  if (!context) return null;

  const cached = semanticCanvasContexts.get(context);
  if (cached) return cached;

  const semanticContext = new Proxy(context, {
    get(target, property) {
      const value = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
    set(target, property, value) {
      let nextValue = value;
      if (typeof value === "string") {
        if (property === "fillStyle" || property === "strokeStyle" || property === "shadowColor") {
          nextValue = resolveCssColor(value);
        } else if (property === "font") {
          nextValue = resolveCssFont(value);
        }
      }
      return Reflect.set(target, property, nextValue, target);
    },
  });

  semanticCanvasContexts.set(context, semanticContext);
  return semanticContext;
}
