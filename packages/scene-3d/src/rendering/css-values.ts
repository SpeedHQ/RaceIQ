/**
 * Resolve imperative renderer values at the CSS boundary. A replay worker
 * receives computed custom properties from the document owning its canvas.
 */
const resolvedColorCache = new Map<string, string>();
const resolvedFontCache = new Map<string, string>();
let themeObserverInstalled = false;
let workerTheme: Record<string, string> | undefined;
let workerProbe: OffscreenCanvasRenderingContext2D | null = null;

export function captureRendererTheme(): Record<string, string> {
  const style = getComputedStyle(document.body);
  const theme: Record<string, string> = {};
  for (let i = 0; i < style.length; i++) {
    const key = style.item(i);
    if (key.startsWith("--")) theme[key] = style.getPropertyValue(key).trim();
  }
  return theme;
}

export function observeRendererTheme(change: (theme: Record<string, string>) => void): () => void {
  const observer = new MutationObserver(() => change(captureRendererTheme()));
  const options = { attributes: true, attributeFilter: ["class", "data-theme", "style"] };
  observer.observe(document.documentElement, options);
  observer.observe(document.body, options);
  return () => observer.disconnect();
}

export function installRendererTheme(theme: Record<string, string>): void {
  workerTheme = theme;
  invalidateCssValueCaches();
}

function substituteTheme(expression: string, theme: Record<string, string>) {
  return expression.replace(/var\((--[\w-]+)\)/g, (ref, key: string) => theme[key] ?? ref);
}

/** Clear resolved renderer values after changing theme variables programmatically. */
export function invalidateCssValueCaches(): void {
  resolvedColorCache.clear();
  resolvedFontCache.clear();
}

function ensureThemeObserver(): void {
  if (themeObserverInstalled || typeof document === "undefined" || typeof MutationObserver === "undefined") return;
  const observer = new MutationObserver(invalidateCssValueCaches);
  const options: MutationObserverInit = { attributes: true, attributeFilter: ["class", "data-theme", "style"] };
  observer.observe(document.documentElement, options);
  if (document.body) observer.observe(document.body, options);
  themeObserverInstalled = true;
}

/** Resolve a CSS color for a main-thread imperative renderer. */
export function resolveCssColor(color: string): string {
  if (!color.includes("var(") && !color.includes("color-mix(")) return color;

  ensureThemeObserver();
  const cached = resolvedColorCache.get(color);
  if (cached) return cached;
  if (workerTheme) {
    let value = substituteTheme(color, workerTheme);
    // Three understands hex/rgb directly. Normalize CSS Color 4 with the
    // worker's own 1px canvas, once per distinct expression and theme.
    if (!/^(#|rgba?\()/.test(value)) {
      workerProbe ??= new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
      if (workerProbe) {
        workerProbe.clearRect(0, 0, 1, 1);
        workerProbe.fillStyle = value;
        workerProbe.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = workerProbe.getImageData(0, 0, 1, 1).data;
        value = a === 255 ? `rgb(${r},${g},${b})` : `rgba(${r},${g},${b},${a / 255})`;
      }
    }
    resolvedColorCache.set(color, value);
    return value;
  }
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return color;

  const probe = document.createElement("span");
  probe.style.color = color;
  probe.style.position = "absolute";
  probe.style.pointerEvents = "none";
  probe.style.visibility = "hidden";
  document.documentElement.appendChild(probe);
  const resolved = getComputedStyle(probe).color.trim();
  probe.remove();

  if (resolved) {
    // Three.Color does not parse every CSS Color 4 format (for example oklch
    // returned by Tailwind variables). Rasterize through the browser's CSS
    // engine, then hand Three.js an rgb/rgba string it can parse.
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (context) {
      context.fillStyle = "rgb(1, 2, 3)";
      const sentinel = context.fillStyle;
      context.fillStyle = resolved;
      if (context.fillStyle !== sentinel && typeof context.getImageData === "function") {
        context.clearRect(0, 0, 1, 1);
        context.fillRect(0, 0, 1, 1);
        const [red, green, blue, alpha] = context.getImageData(0, 0, 1, 1).data;
        const normalized = alpha === 255 ? `rgb(${red}, ${green}, ${blue})` : `rgba(${red}, ${green}, ${blue}, ${alpha / 255})`;
        resolvedColorCache.set(color, normalized);
        return normalized;
      }
    }
    resolvedColorCache.set(color, resolved);
    return resolved;
  }
  return color;
}

/** Resolve a CSS font shorthand for Canvas or a chart library. */
export function resolveCssFont(font: string): string {
  if (!font.includes("var(")) return font;

  ensureThemeObserver();
  const cached = resolvedFontCache.get(font);
  if (cached) return cached;
  if (workerTheme) {
    const value = substituteTheme(font, workerTheme);
    resolvedFontCache.set(font, value);
    return value;
  }
  if (typeof document === "undefined" || typeof getComputedStyle === "undefined") return font;

  const probe = document.createElement("span");
  probe.style.font = font;
  probe.style.position = "absolute";
  probe.style.pointerEvents = "none";
  probe.style.visibility = "hidden";
  document.documentElement.appendChild(probe);
  const resolved = getComputedStyle(probe).font.trim();
  probe.remove();

  if (resolved) {
    resolvedFontCache.set(font, resolved);
    return resolved;
  }
  return font;
}

/** Interpolate CSS-owned endpoints without hard-coding their RGB values. */
export function mixCssColors(from: string, to: string, amount: number): string {
  const t = Math.min(1, Math.max(0, amount));
  // Continuous telemetry can contain thousands of distinct values. Quantizing
  // to one-percent steps keeps the resolver cache bounded without a visible
  // change in the rendered gradient.
  const toPercent = Math.round(t * 100);
  return resolveCssColor(`color-mix(in srgb, ${from} ${100 - toPercent}%, ${to} ${toPercent}%)`);
}
