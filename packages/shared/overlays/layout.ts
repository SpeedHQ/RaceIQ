import { isInputMarkerReference, type InputMarkerReference } from "../racing/live/input-markers";

export const OVERLAY_WIDGETS = [
  "driving",
  "inputs",
  "steering",
  "timing",
  "laps",
  "pace",
  "sectors",
  "standings",
  "nearby",
  "tires",
  "fuel",
  "damage",
  "ers",
  "trackmap",
  "gforce",
  "weather",
  "distance",
  "recap",
  "relative",
  "delta",
  "session",
  "flags",
  "brakepoints",
  "throttlepoints",
  "pit",
] as const;

const INPUT_MARKER_WIDGETS: Partial<Record<string, true>> = { brakepoints: true, throttlepoints: true };

/** Widgets whose placement may carry an input-marker `reference`. */
export function isInputMarkerWidget(widget: string): boolean {
  return INPUT_MARKER_WIDGETS[widget] === true;
}

/** Widgets whose placement may carry `audibleCountdown`. */
export function hasAudibleCountdown(widget: string): boolean {
  return widget === "brakepoints";
}

export type OverlayWidget = (typeof OVERLAY_WIDGETS)[number];

export const OVERLAY_WIDGET_SIZES: Record<OverlayWidget, { width: number; height: number }> = {
  driving: { width: 640, height: 200 },
  inputs: { width: 640, height: 260 },
  steering: { width: 640, height: 260 },
  timing: { width: 640, height: 120 },
  laps: { width: 420, height: 200 },
  pace: { width: 420, height: 260 },
  sectors: { width: 640, height: 150 },
  standings: { width: 420, height: 900 },
  nearby: { width: 420, height: 260 },
  tires: { width: 420, height: 320 },
  fuel: { width: 420, height: 200 },
  damage: { width: 420, height: 360 },
  ers: { width: 420, height: 200 },
  trackmap: { width: 420, height: 420 },
  gforce: { width: 300, height: 340 },
  weather: { width: 420, height: 160 },
  distance: { width: 420, height: 160 },
  recap: { width: 1920, height: 1080 },
  relative: { width: 420, height: 260 },
  delta: { width: 640, height: 80 },
  session: { width: 420, height: 120 },
  flags: { width: 420, height: 120 },
  brakepoints: { width: 420, height: 160 },
  throttlepoints: { width: 420, height: 160 },
  pit: { width: 640, height: 320 },
};

export const MAX_OVERLAY_PLACEMENTS = 24;
export const OVERLAY_MIN_WIDTH = 80;
export const OVERLAY_MAX_WIDTH = 3840;
export const OVERLAY_MIN_HEIGHT = 40;
export const OVERLAY_MAX_HEIGHT = 2160;
export const OVERLAY_MIN_OPACITY = 0.2;
export const OVERLAY_MAX_OPACITY = 1;

export type OverlayUnit = "metric" | "imperial";

export interface OverlayPlacement {
  id: string;
  widget: OverlayWidget;
  enabled: boolean;
  /** Host-reported monitor id; null is the primary monitor. */
  monitor: string | null;
  /** Integer physical pixels relative to the monitor origin. */
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  /** Only where isInputMarkerWidget; absent means DEFAULT_INPUT_MARKER_REFERENCE. */
  reference?: InputMarkerReference;
  /** Only where hasAudibleCountdown; absent means off. */
  audibleCountdown?: boolean;
}

export interface OverlayLayoutV1 {
  version: 1;
  unit: OverlayUnit;
  placements: OverlayPlacement[];
}

export const EMPTY_OVERLAY_LAYOUT: OverlayLayoutV1 = Object.freeze({
  version: 1,
  unit: "metric",
  placements: Object.freeze([]) as unknown as OverlayPlacement[],
}) as OverlayLayoutV1;

export type OverlayHostState = "unsupported" | "stopped" | "starting" | "running" | "failed";
export type OverlayHostReason = "platform" | "feature-disabled" | "no-desktop-host" | "window-error";

export interface OverlayHostStatus {
  state: OverlayHostState;
  reason?: OverlayHostReason;
  editing: boolean;
  /** Stored hide hotkey (see `@raceiq/shared/overlays/hotkey`). */
  hideHotkey: string;
  /** False only while the desktop host reports it could not register `hideHotkey`. */
  hideHotkeyRegistered: boolean;
}

const WIDGET_IDS: ReadonlySet<string> = new Set(OVERLAY_WIDGETS);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isWidgetId(value: unknown): value is string {
  return typeof value === "string" && WIDGET_IDS.has(value);
}

function isMonitor(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function isOpacity(value: unknown): value is number {
  return typeof value === "number" && value >= OVERLAY_MIN_OPACITY && value <= OVERLAY_MAX_OPACITY;
}

function hasValidIdentity(value: Record<string, unknown>): boolean {
  return isNonEmptyString(value.id) && isWidgetId(value.widget) && typeof value.enabled === "boolean" && isMonitor(value.monitor);
}

function hasValidFrame(value: Record<string, unknown>): boolean {
  return Number.isSafeInteger(value.x) && Number.isSafeInteger(value.y) &&
    isIntegerIn(value.width, OVERLAY_MIN_WIDTH, OVERLAY_MAX_WIDTH) &&
    isIntegerIn(value.height, OVERLAY_MIN_HEIGHT, OVERLAY_MAX_HEIGHT);
}

function hasValidReference(value: Record<string, unknown>): boolean {
  const { reference, widget } = value;
  return reference === undefined || (isInputMarkerReference(reference) && typeof widget === "string" && isInputMarkerWidget(widget));
}

function hasValidAudibleCountdown(value: Record<string, unknown>): boolean {
  const { audibleCountdown, widget } = value;
  return audibleCountdown === undefined || (typeof audibleCountdown === "boolean" && typeof widget === "string" && hasAudibleCountdown(widget));
}

function parsePlacement(value: unknown): OverlayPlacement | null {
  if (!isRecord(value) || !hasValidIdentity(value) || !hasValidFrame(value)) return null;
  if (!isOpacity(value.opacity) || !hasValidReference(value) || !hasValidAudibleCountdown(value)) return null;
  const { id, widget, enabled, monitor, x, y, width, height, opacity, reference, audibleCountdown } = value;
  return {
    id: id as string,
    widget: widget as OverlayWidget,
    enabled: enabled as boolean,
    monitor: monitor as string | null,
    x: x as number,
    y: y as number,
    width: width as number,
    height: height as number,
    opacity: opacity as number,
    ...(reference === undefined ? {} : { reference: reference as InputMarkerReference }),
    ...(audibleCountdown === undefined ? {} : { audibleCountdown: audibleCountdown as boolean }),
  };
}

function emptyLayout(): OverlayLayoutV1 {
  return { version: 1, unit: "metric", placements: [] };
}

/** Write path: returns null unless the whole layout is valid. */
export function parseOverlayLayoutStrict(value: unknown): OverlayLayoutV1 | null {
  if (!isRecord(value) || value.version !== 1) return null;
  if (value.unit !== "metric" && value.unit !== "imperial") return null;
  if (!Array.isArray(value.placements) || value.placements.length > MAX_OVERLAY_PLACEMENTS) return null;
  const seen = new Set<string>();
  const placements: OverlayPlacement[] = [];
  for (const raw of value.placements) {
    const placement = parsePlacement(raw);
    if (!placement || seen.has(placement.id)) return null;
    seen.add(placement.id);
    placements.push(placement);
  }
  return { version: 1, unit: value.unit, placements };
}

/** Read path: drops unusable placements, never throws. */
export function parseOverlayLayoutLenient(value: unknown): OverlayLayoutV1 {
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.placements)) return emptyLayout();
  const unit: OverlayUnit = value.unit === "imperial" ? "imperial" : "metric";
  const seen = new Set<string>();
  const placements: OverlayPlacement[] = [];
  for (const raw of value.placements) {
    if (placements.length >= MAX_OVERLAY_PLACEMENTS) break;
    const placement = parsePlacement(raw);
    if (!placement || seen.has(placement.id)) continue;
    seen.add(placement.id);
    placements.push(placement);
  }
  return { version: 1, unit, placements };
}
