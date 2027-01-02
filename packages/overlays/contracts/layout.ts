import { isInputMarkerReference, type InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";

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
  "electronics",
  "trackmap",
  "gforce",
  "weather",
  "distance",
  "recap",
  "relative",
  "radar",
  "delta",
  "segments",
  "session",
  "flags",
  "brakepoints",
  "throttlepoints",
  "pit",
  "fuelgauge",
  "tiregauges",
  "pitwindow",
  "racetimeline",
  "race",
  "experiment",
  "menu",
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

export const TRACK_MAP_ZOOMS = ["full", "proximity"] as const;
export type TrackMapZoom = (typeof TRACK_MAP_ZOOMS)[number];

export function isTrackMapZoom(value: unknown): value is TrackMapZoom {
  return typeof value === "string" && (TRACK_MAP_ZOOMS as readonly string[]).includes(value);
}

/** Magnification of the proximity map; 1 shows 300 m around the car. */
export const TRACK_MAP_ZOOM_LEVEL_MIN = 1;
export const TRACK_MAP_ZOOM_LEVEL_MAX = 6;
export const TRACK_MAP_ZOOM_LEVEL_STEP = 0.5;
export const DEFAULT_TRACK_MAP_ZOOM_LEVEL = 2;

export function isTrackMapZoomLevel(value: unknown): value is number {
  return typeof value === "number" && value >= TRACK_MAP_ZOOM_LEVEL_MIN && value <= TRACK_MAP_ZOOM_LEVEL_MAX;
}

/** Widgets whose placement may carry `mapZoom` and `mapZoomLevel`. */
export function hasTrackMapZoom(widget: string): boolean {
  return widget === "trackmap";
}

export type OverlayWidget = (typeof OVERLAY_WIDGETS)[number];

/** Widgets that accept mouse input in the locked in-game overlay. */
export const INTERACTIVE_OVERLAY_WIDGETS: readonly OverlayWidget[] = ["menu", "experiment"];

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
  electronics: { width: 420, height: 200 },
  trackmap: { width: 420, height: 420 },
  gforce: { width: 300, height: 340 },
  weather: { width: 420, height: 160 },
  distance: { width: 420, height: 160 },
  recap: { width: 1920, height: 1080 },
  relative: { width: 420, height: 260 },
  radar: { width: 300, height: 300 },
  delta: { width: 640, height: 80 },
  segments: { width: 640, height: 120 },
  session: { width: 420, height: 120 },
  flags: { width: 420, height: 120 },
  brakepoints: { width: 420, height: 160 },
  throttlepoints: { width: 420, height: 160 },
  pit: { width: 640, height: 110 },
  fuelgauge: { width: 220, height: 260 },
  tiregauges: { width: 420, height: 260 },
  pitwindow: { width: 420, height: 180 },
  racetimeline: { width: 776, height: 120 },
  race: { width: 480, height: 410 },
  experiment: { width: 420, height: 210 },
  menu: { width: 56, height: 56 },
};

export const MAX_OVERLAY_PLACEMENTS = 24;
export const OVERLAY_MIN_WIDTH = 40;
export const OVERLAY_MAX_WIDTH = 3840;
export const OVERLAY_MIN_HEIGHT = 24;
export const OVERLAY_MAX_HEIGHT = 2160;
export const OVERLAY_MIN_OPACITY = 0.2;
export const OVERLAY_MAX_OPACITY = 1;

export type OverlayUnit = "metric" | "imperial";

const MENU_WINDOW_MIN_WIDTH = 480;
const MENU_WINDOW_MIN_HEIGHT = 320;
export const DEFAULT_MENU_WINDOW_SIZE = { width: 960, height: 640 } as const;

export interface OverlayMenuWindow {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function hasMenuWindow(widget: string): boolean {
  return widget === "menu";
}

export function clampMenuWindowSize(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.min(OVERLAY_MAX_WIDTH, Math.max(MENU_WINDOW_MIN_WIDTH, width)),
    height: Math.min(OVERLAY_MAX_HEIGHT, Math.max(MENU_WINDOW_MIN_HEIGHT, height)),
  };
}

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
  /** Only where hasTrackMapZoom; absent means the whole track. */
  mapZoom?: TrackMapZoom;
  /** Only where hasTrackMapZoom; absent means DEFAULT_TRACK_MAP_ZOOM_LEVEL. */
  mapZoomLevel?: number;
  /** Only where hasMenuWindow; physical pixels relative to the monitor origin. Absent means the default size centred on the monitor. */
  menuWindow?: OverlayMenuWindow;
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

type OverlayHostState = "unsupported" | "stopped" | "starting" | "running" | "failed";
export type OverlayHostReason = "platform" | "feature-disabled" | "no-desktop-host" | "window-error";

/** A monitor the desktop host reported in its last `overlay-applied`, in physical pixels. */
export interface OverlayHostMonitor {
  id: string;
  width: number;
  height: number;
  primary: boolean;
}

export interface OverlayHostStatus {
  state: OverlayHostState;
  reason?: OverlayHostReason;
  editing: boolean;
  /** Monitors from the host's last `overlay-applied`; empty until overlays have run. */
  monitors: OverlayHostMonitor[];
  /** Stored hide hotkey (see `@raceiq/runtime-config/overlay-hide-hotkey`). */
  hideHotkey: string;
  /** False only while the desktop host reports it could not register `hideHotkey`. */
  hideHotkeyRegistered: boolean;
  /** Global talk key a listening session currently wants; null when none does. */
  talkKey: string | null;
  /** False only while `talkKey` could not be registered; null without a desktop host. */
  talkKeyRegistered: boolean | null;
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
  const own = typeof value.widget === "string" && WIDGET_IDS.has(value.widget) ? OVERLAY_WIDGET_SIZES[value.widget as OverlayWidget] : null;
  const minWidth = Math.min(OVERLAY_MIN_WIDTH, own?.width ?? OVERLAY_MIN_WIDTH);
  const minHeight = Math.min(OVERLAY_MIN_HEIGHT, own?.height ?? OVERLAY_MIN_HEIGHT);
  return Number.isSafeInteger(value.x) && Number.isSafeInteger(value.y) &&
    isIntegerIn(value.width, minWidth, OVERLAY_MAX_WIDTH) &&
    isIntegerIn(value.height, minHeight, OVERLAY_MAX_HEIGHT);
}

function migrateLegacyWidget(value: unknown): unknown {
  if (!isRecord(value) || value.widget !== "fuelcalc") return value;
  const { width, height } = OVERLAY_WIDGET_SIZES.menu;
  return { ...value, widget: "menu", width, height };
}

function hasValidReference(value: Record<string, unknown>): boolean {
  const { reference, widget } = value;
  return reference === undefined || (isInputMarkerReference(reference) && typeof widget === "string" && isInputMarkerWidget(widget));
}

function hasValidMapZoom(value: Record<string, unknown>): boolean {
  const { mapZoom, mapZoomLevel, widget } = value;
  if (mapZoom === undefined && mapZoomLevel === undefined) return true;
  return typeof widget === "string" && hasTrackMapZoom(widget)
    && (mapZoom === undefined || isTrackMapZoom(mapZoom)) && (mapZoomLevel === undefined || isTrackMapZoomLevel(mapZoomLevel));
}

function hasValidAudibleCountdown(value: Record<string, unknown>): boolean {
  const { audibleCountdown, widget } = value;
  return audibleCountdown === undefined || (typeof audibleCountdown === "boolean" && typeof widget === "string" && hasAudibleCountdown(widget));
}

function parseMenuWindow(value: Record<string, unknown>): OverlayMenuWindow | undefined {
  const { menuWindow, widget } = value;
  if (typeof widget !== "string" || !hasMenuWindow(widget) || !isRecord(menuWindow)) return undefined;
  const { x, y, width, height } = menuWindow;
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)) return undefined;
  return { x: x as number, y: y as number, ...clampMenuWindowSize(width as number, height as number) };
}

function parsePlacement(raw: unknown): OverlayPlacement | null {
  const value = migrateLegacyWidget(raw);
  if (!isRecord(value) || !hasValidIdentity(value) || !hasValidFrame(value)) return null;
  if (!isOpacity(value.opacity) || !hasValidReference(value) || !hasValidAudibleCountdown(value) || !hasValidMapZoom(value)) return null;
  const { id, widget, enabled, monitor, x, y, width, height, opacity, reference, audibleCountdown, mapZoom, mapZoomLevel } = value;
  const menuWindow = parseMenuWindow(value);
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
    ...(mapZoom === undefined ? {} : { mapZoom: mapZoom as TrackMapZoom }),
    ...(mapZoomLevel === undefined ? {} : { mapZoomLevel: mapZoomLevel as number }),
    ...(menuWindow === undefined ? {} : { menuWindow }),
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
