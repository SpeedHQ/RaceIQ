/** Semantic ids whose mapping decides whether a merged overlay widget has anything to show for a game. */
export const TIRES_WIDGET_SEMANTICS = [
  "tires.tire-wear",
  "tires.tire-pressure",
  "tire.temperature.surface.representative",
  "tire.temperature.surface.inner",
  "tire.temperature.surface.middle",
  "tire.temperature.surface.outer",
  "tire.temperature.core",
  "tire.temperature.carcass.left",
  "tire.temperature.carcass.middle",
  "tire.temperature.carcass.right",
  "brakes.brake-temp",
] as const;
export const RACE_ORDER_WIDGET_SEMANTICS = ["race.competitor.position"] as const;
export const ELECTRONICS_WIDGET_SEMANTICS = [
  "electronics.traction-control-level",
  "electronics.tc-cut",
  "electronics.tc-cut-level",
  "electronics.abs-level",
  "electronics.tc-active",
  "electronics.abs-active",
  "electronics.tc-intervention",
  "electronics.abs-intervention",
  "aero.drs-active",
  "fuel.battery-charge-fraction",
] as const;
export const FUEL_WIDGET_SEMANTICS = ["fuel.fuel"] as const;
export const PIT_WIDGET_SEMANTICS = FUEL_WIDGET_SEMANTICS;
export const TRACKMAP_WIDGET_SEMANTICS = ["motion.position-x", "motion.position-z", "timing.lap-fraction"] as const;
