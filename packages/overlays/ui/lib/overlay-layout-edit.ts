import {
  hasAudibleCountdown,
  hasMenuWindow,
  hasTrackMapZoom,
  clampMenuWindowSize,
  type OverlayMenuWindow,
  type TrackMapZoom,
  MAX_OVERLAY_PLACEMENTS,
  OVERLAY_MAX_HEIGHT,
  OVERLAY_MAX_OPACITY,
  OVERLAY_MAX_WIDTH,
  OVERLAY_MIN_HEIGHT,
  OVERLAY_MIN_OPACITY,
  OVERLAY_MIN_WIDTH,
  OVERLAY_WIDGET_SIZES,
  type OverlayLayoutV1,
  type OverlayPlacement,
  type OverlayUnit,
  type OverlayWidget,
  isInputMarkerWidget,
} from "../../contracts/layout";
import type { InputMarkerReference } from "@raceiq/shared/racing/live/input-markers";

/** Editor-side bound for x/y; the contract only requires safe integers. */
const OVERLAY_COORD_LIMIT = 100_000;

export type EditablePlacementField = "x" | "y" | "width" | "height" | "opacity";
type PlacementPatch = Partial<Pick<OverlayPlacement, "enabled" | "monitor" | "x" | "y" | "width" | "height" | "opacity" | "widget">>;

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function clampPlacementField(field: EditablePlacementField, value: number, fallback: number): number {
  switch (field) {
    case "x":
    case "y":
      return clampInt(value, -OVERLAY_COORD_LIMIT, OVERLAY_COORD_LIMIT, fallback);
    case "width":
      return clampInt(value, OVERLAY_MIN_WIDTH, OVERLAY_MAX_WIDTH, fallback);
    case "height":
      return clampInt(value, OVERLAY_MIN_HEIGHT, OVERLAY_MAX_HEIGHT, fallback);
    case "opacity":
      return Number.isFinite(value) ? Math.min(OVERLAY_MAX_OPACITY, Math.max(OVERLAY_MIN_OPACITY, Math.round(value * 100) / 100)) : fallback;
  }
}

export function canAddPlacement(layout: OverlayLayoutV1): boolean {
  return layout.placements.length < MAX_OVERLAY_PLACEMENTS;
}

function createPlacement(widget: OverlayWidget, id: string, index: number): OverlayPlacement {
  const { width, height } = OVERLAY_WIDGET_SIZES[widget];
  const offset = (index % 10) * 24;
  return { id, widget, enabled: true, monitor: null, x: 40 + offset, y: 40 + offset, width, height, opacity: 1 };
}

/** Returns the same layout object when the placement cap is reached. */
export function addPlacement(layout: OverlayLayoutV1, widget: OverlayWidget, id: string): OverlayLayoutV1 {
  if (!canAddPlacement(layout)) return layout;
  return { ...layout, placements: [...layout.placements, createPlacement(widget, id, layout.placements.length)] };
}

/** Later placements render on top; moves the placement to the end. Returns the same layout when already topmost. */
export function bringPlacementToFront(layout: OverlayLayoutV1, id: string): OverlayLayoutV1 {
  const index = layout.placements.findIndex((placement) => placement.id === id);
  if (index < 0 || index === layout.placements.length - 1) return layout;
  const placements = layout.placements.filter((placement) => placement.id !== id);
  placements.push(layout.placements[index]);
  return { ...layout, placements };
}

export function removePlacement(layout: OverlayLayoutV1, id: string): OverlayLayoutV1 {
  return { ...layout, placements: layout.placements.filter((placement) => placement.id !== id) };
}

function applyPatch(placement: OverlayPlacement, patch: PlacementPatch): OverlayPlacement {
  const next = { ...placement, ...patch };
  for (const field of ["x", "y", "width", "height", "opacity"] as const) {
    if (field in patch) next[field] = clampPlacementField(field, next[field], placement[field]);
  }
  return next;
}

/** Applies a patch; numeric fields are clamped to contract bounds. */
export function updatePlacement(layout: OverlayLayoutV1, id: string, patch: PlacementPatch): OverlayLayoutV1 {
  return {
    ...layout,
    placements: layout.placements.map((placement) => placement.id === id ? applyPatch(placement, patch) : placement),
  };
}

/** Applies one patch per placement id in a single layout change. */
export function updatePlacements(layout: OverlayLayoutV1, patches: Readonly<Record<string, PlacementPatch>>): OverlayLayoutV1 {
  return {
    ...layout,
    placements: layout.placements.map((placement) => {
      const patch = patches[placement.id];
      return patch ? applyPatch(placement, patch) : placement;
    }),
  };
}

/** Ignored for placements whose widget does not use input markers. */
export function setPlacementReference(layout: OverlayLayoutV1, id: string, reference: InputMarkerReference): OverlayLayoutV1 {
  return {
    ...layout,
    placements: layout.placements.map((placement) => placement.id === id && isInputMarkerWidget(placement.widget) ? { ...placement, reference } : placement),
  };
}

export function setPlacementAudibleCountdown(layout: OverlayLayoutV1, id: string, audibleCountdown: boolean): OverlayLayoutV1 {
  return {
    ...layout,
    placements: layout.placements.map((placement) => placement.id === id && hasAudibleCountdown(placement.widget) ? { ...placement, audibleCountdown } : placement),
  };
}

export function setPlacementMapZoom(layout: OverlayLayoutV1, id: string, mapZoom: TrackMapZoom): OverlayLayoutV1 {
  return {
    ...layout,
    placements: layout.placements.map((placement) => placement.id === id && hasTrackMapZoom(placement.widget) ? { ...placement, mapZoom } : placement),
  };
}

export function setPlacementMapZoomLevel(layout: OverlayLayoutV1, id: string, mapZoomLevel: number): OverlayLayoutV1 {
  return {
    ...layout,
    placements: layout.placements.map((placement) => placement.id === id && hasTrackMapZoom(placement.widget) ? { ...placement, mapZoomLevel } : placement),
  };
}

export function setPlacementMenuWindow(layout: OverlayLayoutV1, id: string, menuWindow: OverlayMenuWindow): OverlayLayoutV1 {
  const next = { x: Math.round(menuWindow.x), y: Math.round(menuWindow.y), ...clampMenuWindowSize(Math.round(menuWindow.width), Math.round(menuWindow.height)) };
  return {
    ...layout,
    placements: layout.placements.map((placement) => placement.id === id && hasMenuWindow(placement.widget) ? { ...placement, menuWindow: next } : placement),
  };
}

export function setLayoutUnit(layout: OverlayLayoutV1, unit: OverlayUnit): OverlayLayoutV1 {
  return { ...layout, unit };
}

type ComparedPlacementField = Exclude<keyof OverlayPlacement, "menuWindow">;
/** A record so a new placement field fails to compile here instead of leaving Save disabled. */
const COMPARED_PLACEMENT_FIELD_SET: Record<ComparedPlacementField, true> = {
  id: true, widget: true, enabled: true, monitor: true, x: true, y: true, width: true, height: true, opacity: true,
  reference: true, audibleCountdown: true, mapZoom: true, mapZoomLevel: true,
};
const COMPARED_PLACEMENT_FIELDS = Object.keys(COMPARED_PLACEMENT_FIELD_SET) as ComparedPlacementField[];

export function layoutsEqual(a: OverlayLayoutV1, b: OverlayLayoutV1): boolean {
  if (a === b) return true;
  if (a.version !== b.version || a.unit !== b.unit || a.placements.length !== b.placements.length) return false;
  return a.placements.every((p, i) => {
    const q = b.placements[i]!;
    const sameWindow = p.menuWindow === q.menuWindow
      || (p.menuWindow !== undefined && q.menuWindow !== undefined
        && p.menuWindow.x === q.menuWindow.x && p.menuWindow.y === q.menuWindow.y
        && p.menuWindow.width === q.menuWindow.width && p.menuWindow.height === q.menuWindow.height);
    return sameWindow && COMPARED_PLACEMENT_FIELDS.every((field) => p[field] === q[field]);
  });
}

/**
 * The layout the editor shows: local unsaved edits win; otherwise the server
 * version. Remote updates therefore never clobber a pending draft (UE7).
 */
export function effectiveLayout(draft: OverlayLayoutV1 | null, server: OverlayLayoutV1): OverlayLayoutV1 {
  return draft ?? server;
}

export function isDirty(draft: OverlayLayoutV1 | null, server: OverlayLayoutV1): boolean {
  return draft !== null && !layoutsEqual(draft, server);
}
