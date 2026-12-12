import type { OverlayWidget } from "@raceiq/shared/overlays/layout";
import { variablesById } from "@raceiq/shared/telemetry/catalog/query";
import { FUEL_WIDGET_SEMANTICS, TIRES_WIDGET_SEMANTICS, TRACKMAP_WIDGET_SEMANTICS } from "./overlay-widget-semantics";

/**
 * Required semantic ids per widget that depends on game-specific channels, from the overlay contract's widget
 * table. A widget is available for a game when at least one id is mapped
 * (kind other than `unavailable`) for that game in the telemetry catalog.
 * `"context"` widgets read server-published `frame.context` values that every
 * game produces, so they are available for every game.
 */
export const OVERLAY_WIDGET_REQUIRED_SEMANTICS: Partial<Record<OverlayWidget, readonly string[] | "context">> = {
  // race.race-position alone is not enough: FM 2023 reports it but no competitor timing.
  relative: [
    "race.competitor.position",
    "race.competitor.driver-name",
    "timing.competitor.gap-to-ahead",
    "timing.gap-ahead-ms",
    "timing.gap-behind-ms",
    "timing.competitor.relative-gap",
  ],
  delta: "context",
  sectors: "context",
  fuel: FUEL_WIDGET_SEMANTICS,
  tires: TIRES_WIDGET_SEMANTICS,
  trackmap: TRACKMAP_WIDGET_SEMANTICS,
  session: [
    "timing.session-time-left-ms",
    "timing.session-time-remain",
    "session.laps-remaining",
    "timing.total-laps",
  ],
  flags: ["race.flag-status", "diagnostics.vehicle-fia-flags", "session.session-flags"],
};

export function isSemanticMappedForGame(semanticId: string, gameId: string): boolean {
  const link = (variablesById.get(semanticId)?.games as Record<string, { kind: string } | undefined> | undefined)?.[gameId];
  return link !== undefined && link.kind !== "unavailable";
}

/** True for widgets without a requirement entry (existing widgets). */
export function isWidgetAvailableForGame(widget: OverlayWidget, gameId: string): boolean {
  const required = OVERLAY_WIDGET_REQUIRED_SEMANTICS[widget];
  if (required === undefined || required === "context") return true;
  return required.some((id) => isSemanticMappedForGame(id, gameId));
}

export function availableGameIdsForWidget(widget: OverlayWidget, gameIds: readonly string[]): string[] {
  return gameIds.filter((gameId) => isWidgetAvailableForGame(widget, gameId));
}
