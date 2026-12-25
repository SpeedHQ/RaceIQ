import type { OverlayWidget } from "../../contracts/layout";
import { isSemanticMappedForGame } from "@raceiq/shared/telemetry/catalog/query";
import { areSemanticGroupsMappedForGame, BRAKE_MARKER_SEMANTICS, THROTTLE_MARKER_SEMANTICS } from "@raceiq/shared/racing/live/input-markers";
import {
  ELECTRONICS_WIDGET_SEMANTICS,
  FUEL_WIDGET_SEMANTICS,
  PIT_WIDGET_SEMANTICS,
  RACE_ORDER_WIDGET_SEMANTICS,
  TIRES_WIDGET_SEMANTICS,
  TRACKMAP_WIDGET_SEMANTICS,
} from "./overlay-widget-semantics";

/** A list needs one mapped id; `allOf` needs one mapped id from every group. */
type WidgetRequirement = readonly string[] | "context" | { allOf: readonly (readonly string[])[] } | { games: readonly string[] };

/**
 * Required semantic ids per widget that depends on game-specific channels, from the overlay contract's widget
 * table. A widget is available for a game when at least one id is mapped
 * (kind other than `unavailable`) for that game in the telemetry catalog.
 * `"context"` widgets read server-published `frame.context` values that every
 * game produces, so they are available for every game.
 */
export const OVERLAY_WIDGET_REQUIRED_SEMANTICS: Partial<Record<OverlayWidget, WidgetRequirement>> = {
  experiment: { games: ["ac-evo"] },
  // race.race-position alone is not enough: FM 2023 reports it but no competitor timing.
  relative: [
    "race.competitor.position",
    "race.competitor.driver-name",
    "timing.competitor.gap-to-ahead",
    "timing.gap-ahead-ms",
    "timing.gap-behind-ms",
    "timing.competitor.relative-gap",
  ],
  standings: RACE_ORDER_WIDGET_SEMANTICS,
  nearby: RACE_ORDER_WIDGET_SEMANTICS,
  radar: ["motion.competitor.position-x", "identity.car-left-right"],
  delta: "context",
  segments: "context",
  sectors: "context",
  fuel: FUEL_WIDGET_SEMANTICS,
  electronics: ELECTRONICS_WIDGET_SEMANTICS,
  tires: TIRES_WIDGET_SEMANTICS,
  trackmap: TRACKMAP_WIDGET_SEMANTICS,
  session: [
    "timing.session-time-left-ms",
    "timing.session-time-remain",
    "session.laps-remaining",
    "timing.total-laps",
  ],
  flags: ["race.flag-status", "diagnostics.vehicle-fia-flags", "session.session-flags", "race.sector-flags"],
  brakepoints: { allOf: BRAKE_MARKER_SEMANTICS },
  throttlepoints: { allOf: THROTTLE_MARKER_SEMANTICS },
  pit: PIT_WIDGET_SEMANTICS,
  fuelgauge: FUEL_WIDGET_SEMANTICS,
  tiregauges: TIRES_WIDGET_SEMANTICS,
};

/** True for widgets without a requirement entry (existing widgets). */
export function isWidgetAvailableForGame(widget: OverlayWidget, gameId: string): boolean {
  const required = OVERLAY_WIDGET_REQUIRED_SEMANTICS[widget];
  if (required === undefined || required === "context") return true;
  if ("games" in required) return required.games.includes(gameId);
  if ("allOf" in required) return areSemanticGroupsMappedForGame(required.allOf, gameId);
  return required.some((id) => isSemanticMappedForGame(id, gameId));
}

export function availableGameIdsForWidget(widget: OverlayWidget, gameIds: readonly string[]): string[] {
  return gameIds.filter((gameId) => isWidgetAvailableForGame(widget, gameId));
}
