import { getGame } from "@raceiq/shared/games/registry";
import { resolveAnalysisTelemetry } from "@raceiq/shared/racing/analysis/telemetry-capabilities";
import { resolveBalance } from "@raceiq/analysis-core/racing/analysis/metric-values";
import type { GameId } from "@raceiq/shared/games/ids";
import type { ReplaySession } from "@raceiq/lap-replay-contracts";
import type { m as messages } from "@raceiq/client-platform/messages";

type ReplayMessages = typeof messages;
import { AMS2_BALANCE_METRIC } from "../spectate-analytics";

export const ANALYTICS_WIDGETS = ["delta", "grip", "braking", "throttle", "phases", "apex", "coasting", "shifts", "handling", "slip", "ers", "tires"] as const;
export type AnalyticsWidget = (typeof ANALYTICS_WIDGETS)[number];
/** Widgets that show the packet at the playback cursor. */
const LIVE_WIDGETS = ["chassis", "g-circle", "inputs", "engine", "tires", "suspension", "wheel-slip"] as const;
export type LiveWidget = (typeof LIVE_WIDGETS)[number];
/** Scatter plots of every sample in the cursor's segment. */
const SEGMENT_PLOTS = ["gg", "steer-lateral", "rpm-speed", "brake-longitudinal", "slip-lateral"] as const;
export type SegmentPlot = (typeof SEGMENT_PLOTS)[number];
/** Traces and distributions of the cursor's segment. */
const SEGMENT_TRACES = ["traces", "histograms"] as const;
export type SegmentTrace = (typeof SEGMENT_TRACES)[number];

/** Picture-first widgets for a quick read of the car and driver. */
export const BASICS_WIDGETS = ["coach", "pedals", "gain-loss", "grip-gauge", "tire-picture", "energy-sections"] as const;
export type BasicsWidget = (typeof BASICS_WIDGETS)[number];
/** Catalog groups, in the order the catalog lists them. Base panels without a widget kind belong to `panels`. */
export const DOCK_CATEGORIES = ["basics", "live", "plots", "traces", "stats", "panels"] as const;
export type DockCategory = (typeof DOCK_CATEGORIES)[number];

export type DockWidgetKey = `basics:${BasicsWidget}` | `stats:${AnalyticsWidget}` | `live:${LiveWidget}` | `plots:${SegmentPlot}` | `traces:${SegmentTrace}`;
type DockWidgetKind = "basics" | "stats" | "live" | "plots" | "traces";
const PANEL_GROUP: Record<DockWidgetKind, string> = { basics: "basics", stats: "analytics", live: "live", plots: "segment", traces: "segment" };
export const dockWidgetKeys: readonly DockWidgetKey[] = [
  ...BASICS_WIDGETS.map((widget) => `basics:${widget}` as const),
  ...LIVE_WIDGETS.map((widget) => `live:${widget}` as const),
  ...SEGMENT_PLOTS.map((widget) => `plots:${widget}` as const),
  ...SEGMENT_TRACES.map((widget) => `traces:${widget}` as const),
  ...ANALYTICS_WIDGETS.map((widget) => `stats:${widget}` as const),
];
export function splitDockWidgetKey(key: DockWidgetKey): { kind: DockWidgetKind; name: string } {
  const at = key.indexOf(":");
  return { kind: key.slice(0, at) as DockWidgetKind, name: key.slice(at + 1) };
}
/** Panel ids keep the original `<prefix>-analytics-<widget>` form, so saved layouts stay valid. */
export function dockWidgetPanelId(prefix: "spectate" | "replay", key: DockWidgetKey): string {
  const { kind, name } = splitDockWidgetKey(key);
  return `${prefix}-${PANEL_GROUP[kind]}-${name}`;
}

export function analyticsWidgetTitles(m: ReplayMessages): Record<AnalyticsWidget, string> {
  return {
    delta: m.spectate_analytics_delta(), grip: m.live_grip(), braking: m.label_braking(), throttle: m.chart_throttle(),
    phases: m.spectate_analytics_corner_phases(), apex: m.spectate_analytics_apex(), coasting: m.spectate_analytics_coasting(),
    shifts: m.spectate_analytics_shifts(), handling: m.label_handling(), slip: m.spectate_analytics_slip(), ers: m.f1ers_label(), tires: m.label_tires(),
  };
}
export function dockWidgetTitles(m: ReplayMessages): Record<DockWidgetKey, string> {
  const stats = analyticsWidgetTitles(m);
  return {
    ...Object.fromEntries(ANALYTICS_WIDGETS.map((widget) => [`stats:${widget}`, stats[widget]])) as Record<`stats:${AnalyticsWidget}`, string>,
    "live:chassis": m.spectate_widget_chassis(), "live:g-circle": m.spectate_widget_g_circle(), "live:inputs": m.spectate_widget_inputs(), "live:engine": m.spectate_widget_engine(),
    "live:tires": m.spectate_widget_tire_temps(), "live:suspension": m.spectate_widget_suspension(), "live:wheel-slip": m.spectate_widget_wheel_slip(),
    "plots:gg": m.spectate_widget_gg(), "plots:steer-lateral": m.spectate_widget_steer_lateral(), "plots:rpm-speed": m.spectate_widget_rpm_speed(),
    "plots:brake-longitudinal": m.spectate_widget_brake_longitudinal(), "plots:slip-lateral": m.spectate_widget_slip_lateral(),
    "traces:traces": m.spectate_widget_traces(), "traces:histograms": m.spectate_widget_histograms(),
    "basics:coach": m.spectate_widget_coach(), "basics:pedals": m.spectate_widget_pedals(),
    "basics:gain-loss": m.spectate_widget_gain_loss(), "basics:grip-gauge": m.spectate_widget_grip_gauge(), "basics:tire-picture": m.spectate_widget_tire_picture(),
    "basics:energy-sections": m.spectate_widget_energy_sections(),
  };
}
export function dockCategoryLabels(m: ReplayMessages): Record<DockCategory, string> {
  return {
    basics: m.spectate_dock_category_basics(),
    live: m.spectate_dock_category_live(), plots: m.spectate_dock_category_plots(), traces: m.spectate_dock_category_traces(),
    stats: m.spectate_dock_category_stats(), panels: m.spectate_dock_category_panels(),
  };
}
export function dockCategoryHints(m: ReplayMessages): Record<DockCategory, string> {
  return {
    basics: m.spectate_dock_category_basics_hint(),
    live: m.spectate_dock_category_live_hint(), plots: m.spectate_dock_category_plots_hint(), traces: m.spectate_dock_category_traces_hint(),
    stats: m.spectate_dock_category_stats_hint(), panels: m.spectate_dock_category_panels_hint(),
  };
}

export const RPM_CHANNELS = ["engine.current-engine-rpm", "engine.rpm"] as const;
export const SUSPENSION_CHANNELS = ["suspension.suspension-travel-m", "suspension.norm-suspension-travel"] as const;

interface RecordedChannels { has: (...ids: string[]) => boolean; balance: boolean }
const recordedByPair = new WeakMap<ReplaySession, RecordedChannels>();
/** `has` is true when lap A or lap B recorded any of the ids as a number or a four-wheel array. */
function recordedChannels(pair: ReplaySession): RecordedChannels {
  const cached = recordedByPair.get(pair);
  if (cached) return cached;
  const laps = pair.b ? [pair.a, pair.b] : [pair.a];
  const finite = (value: unknown) => typeof value === "number" && Number.isFinite(value);
  const channelCache = new Map<string, boolean>();
  const one = (id: string) => {
    let found = channelCache.get(id);
    if (found === undefined) {
      found = laps.some((lap) => lap.samples.some((sample) => {
        const value = sample.values[id];
        return finite(value) || (Array.isArray(value) && value.length >= 4 && value.slice(0, 4).every(finite));
      }));
      channelCache.set(id, found);
    }
    return found;
  };
  const metric = pair.gameId === "ams2" ? AMS2_BALANCE_METRIC : resolveAnalysisTelemetry(getGame(pair.gameId)).balance;
  const balance = laps.some((lap) => lap.samples.some((sample) => resolveBalance({ values: sample.values }, metric) !== null));
  const recorded = { has: (...ids: string[]) => ids.some(one), balance };
  recordedByPair.set(pair, recorded);
  return recorded;
}

const availabilityByPair = new WeakMap<ReplaySession, ReadonlySet<AnalyticsWidget>>();
/** Widgets whose channels lap A or lap B actually recorded; the dock offers only these. */
export function availableAnalyticsWidgets(pair: ReplaySession): ReadonlySet<AnalyticsWidget> {
  const cached = availabilityByPair.get(pair);
  if (cached) return cached;
  const { has, balance } = recordedChannels(pair);
  const widgets = new Set<AnalyticsWidget>();
  const add = (widget: AnalyticsWidget, ok: boolean) => { if (ok) widgets.add(widget); };
  add("delta", pair.b !== null && !!pair.comparison.traces?.distance.length && !!pair.comparison.timeDelta?.length);
  add("grip", has("motion.acceleration-x") && has("motion.acceleration-z"));
  add("braking", has("inputs.brake"));
  add("throttle", has("inputs.accel"));
  add("phases", has("inputs.brake") && has("inputs.accel"));
  add("apex", has("motion.speed"));
  add("coasting", has("inputs.brake") && has("inputs.accel"));
  add("shifts", has("inputs.gear"));
  add("handling", balance);
  add("slip", has("tires.tire-slip-ratio"));
  add("ers", has("fuel.ers-store-energy", "fuel.ers-deployed", "fuel.ers-harvested"));
  add("tires", has("tire.temperature.surface.representative"));
  availabilityByPair.set(pair, widgets);
  return widgets;
}

const dockAvailabilityByPair = new WeakMap<ReplaySession, ReadonlySet<DockWidgetKey>>();
/** Every dock widget, of any kind, whose channels lap A or lap B recorded. */
export function availableDockWidgets(pair: ReplaySession): ReadonlySet<DockWidgetKey> {
  const cached = dockAvailabilityByPair.get(pair);
  if (cached) return cached;
  const { has } = recordedChannels(pair);
  const lateral = has("motion.acceleration-x"), longitudinal = has("motion.acceleration-z");
  const widgets = new Set<DockWidgetKey>();
  const add = (widget: DockWidgetKey, ok: boolean) => { if (ok) widgets.add(widget); };
  add("basics:coach", pair.b !== null && has("inputs.brake", "inputs.accel", "motion.speed"));
  add("basics:pedals", has("inputs.accel", "inputs.brake", "inputs.steer"));
  add("basics:gain-loss", pair.b !== null);
  add("basics:grip-gauge", lateral && longitudinal);
  add("basics:tire-picture", has("tire.temperature.surface.representative") || recordedChannels(pair).balance);
  add("basics:energy-sections", has("fuel.ers-deployed"));
  add("live:chassis", has("suspension.suspension-travel-m", "tire.temperature.surface.representative", "tire.temperature.core", "tires.wheel-rotation-speed"));
  add("live:g-circle", lateral && longitudinal);
  add("live:inputs", has("inputs.accel", "inputs.brake", "inputs.steer", "inputs.clutch"));
  add("live:engine", has("inputs.gear", ...RPM_CHANNELS));
  add("live:tires", has("tire.temperature.surface.representative", "tire.temperature.core"));
  add("live:suspension", has(...SUSPENSION_CHANNELS));
  add("live:wheel-slip", has("tires.tire-slip-ratio", "tires.tire-slip-angle"));
  add("plots:gg", lateral && longitudinal);
  add("plots:steer-lateral", has("inputs.steer") && lateral);
  add("plots:rpm-speed", has(...RPM_CHANNELS) && has("motion.speed"));
  add("plots:brake-longitudinal", has("inputs.brake") && longitudinal);
  add("plots:slip-lateral", has("tires.tire-slip-angle") && lateral);
  add("traces:traces", has("motion.speed", "inputs.accel", "inputs.brake", "inputs.steer"));
  add("traces:histograms", has("motion.speed", "inputs.accel", "inputs.brake", "inputs.steer"));
  for (const widget of availableAnalyticsWidgets(pair)) widgets.add(`stats:${widget}`);
  dockAvailabilityByPair.set(pair, widgets);
  return widgets;
}

type DockPresetId = "basics" | "current" | "corners" | "car" | "braking" | "traction" | "hybrid";
/**
 * Share of its column's height a widget takes (`grow`) and the least it needs to stay readable (`minHeight`, px).
 * A column shorter than its widgets' minimums scrolls as one; otherwise the widgets fill it.
 */
interface DockWidgetSize { grow: number; minHeight: number }
const BASICS_SIZES: Record<BasicsWidget, DockWidgetSize> = {
  coach: { grow: 1.1, minHeight: 180 }, pedals: { grow: 1.3, minHeight: 140 }, "gain-loss": { grow: 1, minHeight: 170 },
  "grip-gauge": { grow: 0.9, minHeight: 150 }, "tire-picture": { grow: 1.5, minHeight: 250 }, "energy-sections": { grow: 1, minHeight: 170 },
};
const LIVE_SIZES: Record<LiveWidget, DockWidgetSize> = {
  chassis: { grow: 1.6, minHeight: 274 }, "g-circle": { grow: 1.2, minHeight: 160 }, inputs: { grow: 1, minHeight: 140 }, engine: { grow: 1, minHeight: 170 },
  tires: { grow: 1, minHeight: 150 }, suspension: { grow: 0.8, minHeight: 110 }, "wheel-slip": { grow: 1, minHeight: 150 },
};
const STATS_SIZES: Record<AnalyticsWidget, DockWidgetSize> = {
  delta: { grow: 0.6, minHeight: 100 }, grip: { grow: 1, minHeight: 200 }, braking: { grow: 1.1, minHeight: 228 }, throttle: { grow: 0.9, minHeight: 172 },
  phases: { grow: 1.2, minHeight: 250 }, apex: { grow: 1, minHeight: 200 }, coasting: { grow: 0.9, minHeight: 172 }, shifts: { grow: 1.2, minHeight: 250 },
  handling: { grow: 1.2, minHeight: 250 }, slip: { grow: 1.1, minHeight: 190 }, ers: { grow: 1.1, minHeight: 230 }, tires: { grow: 1.2, minHeight: 230 },
};
const COMPARE_ROW_EXTRA = 56;
const STACKS_SECOND_ROW: Partial<Record<DockWidgetKey, true>> = {
  "basics:pedals": true, "live:chassis": true, "live:inputs": true, "live:tires": true, "live:suspension": true, "live:wheel-slip": true,
};
function baseDockWidgetSize(key: DockWidgetKey): DockWidgetSize {
  const { kind, name } = splitDockWidgetKey(key);
  switch (kind) {
    case "basics": return BASICS_SIZES[name as BasicsWidget];
    case "live": return LIVE_SIZES[name as LiveWidget];
    case "stats": return STATS_SIZES[name as AnalyticsWidget];
    case "plots": return { grow: 1.4, minHeight: 210 };
    case "traces": return name === "histograms" ? { grow: 1.5, minHeight: 280 } : { grow: 1.5, minHeight: 210 };
  }
}
/** `comparing` raises the minimum for widgets that stack a second row per value for lap B. */
export function dockWidgetSize(key: DockWidgetKey, comparing = false): DockWidgetSize {
  const size = baseDockWidgetSize(key);
  const stacks = STACKS_SECOND_ROW[key] === true || (splitDockWidgetKey(key).kind === "stats" && key !== "stats:delta");
  return comparing && stacks ? { ...size, minHeight: size.minHeight + COMPARE_ROW_EXTRA } : size;
}

/**
 * Each inner list is one dock column, stacked top to bottom; a column's widgets share its height.
 * Every page answers one driving problem: the widget that answers it leads, the numbers that back it follow.
 */
interface GameDockPreset { id: DockPresetId; columns: readonly (readonly DockWidgetKey[])[] }
/** Where am I losing time: the coach's call and where the gap grew on the left; the pedals and grip behind it on the right. */
const BASICS_PRESET: GameDockPreset = {
  id: "basics", columns: [["basics:coach", "basics:gain-loss"], ["basics:pedals", "basics:grip-gauge"]],
};
/** What is the car doing now: springs, tires and slip as one picture; the g and the inputs causing it on the right. */
const CURRENT_PRESET: GameDockPreset = {
  id: "current", columns: [["live:chassis"], ["live:g-circle", "live:inputs", "live:engine"]],
};
/** Entry, apex or exit: the time each phase cost and the corner as traces on the left; the numbers behind them on the right. */
const CORNERS_PRESET: GameDockPreset = {
  id: "corners", columns: [["stats:phases", "traces:traces"], ["stats:braking", "stats:apex"]],
};
/** Understeer or oversteer: the balance verdict and the g on the left; which axle carries the load and slides on the right. */
const CAR_PRESET: GameDockPreset = {
  id: "car", columns: [["stats:handling", "plots:gg"], ["live:chassis", "basics:grip-gauge"]],
};
/** Braking too early or too gently: the stop as traces and numbers on the left; nose dive, lockups and deceleration on the right. */
const BRAKING_PRESET: GameDockPreset = {
  id: "braking", columns: [["traces:traces", "stats:braking"], ["live:chassis", "plots:brake-longitudinal"]],
};
/** Losing drive on exit: throttle pickup on the left; each wheel's slip, wheelspin counts and squat on the right. */
const TRACTION_PRESET: GameDockPreset = {
  id: "traction", columns: [["traces:traces", "stats:throttle"], ["stats:slip", "live:chassis"]],
};
const DEFAULT_DOCK_PRESETS: readonly GameDockPreset[] = [BASICS_PRESET, CURRENT_PRESET, CORNERS_PRESET, CAR_PRESET, BRAKING_PRESET, TRACTION_PRESET];
const DOCK_PRESETS_BY_GAME: Partial<Record<GameId, readonly GameDockPreset[]>> = {
  // Is energy deployed where it pays: what was deployed, section by section, on the left; the delta, throttle and gears that spend it on the right.
  "f1-2025": [...DEFAULT_DOCK_PRESETS, { id: "hybrid", columns: [["stats:ers", "basics:energy-sections"], ["stats:delta", "stats:throttle", "live:engine"]] }],
};
/** Where time goes needs two laps, and the Overview of a single lap already shows the car as it is now. */
const COMPARE_ONLY_PRESETS: ReadonlySet<DockPresetId> = new Set<DockPresetId>(["basics", "current"]);
export const dockPresetsForGame = (gameId: GameId, comparing = true): readonly GameDockPreset[] => (DOCK_PRESETS_BY_GAME[gameId] ?? DEFAULT_DOCK_PRESETS).filter((preset) => comparing || !COMPARE_ONLY_PRESETS.has(preset.id));

export function dockPresetLabels(m: ReplayMessages): Record<DockPresetId, string> {
  return {
    basics: m.spectate_dock_preset_basics(), braking: m.label_braking(), traction: m.analyse_dynamics_traction(),
    current: m.spectate_dock_preset_current(),
    corners: m.spectate_dock_preset_corners(), car: m.spectate_dock_preset_car(), hybrid: m.spectate_dock_preset_hybrid(),
  };
}

/** The driving problem each page answers, and what on the page tells the driver the answer. A single lap has no delta to point at. */
interface DockPresetBrief { question: string; lookFor: string }
export function dockPresetBriefs(m: ReplayMessages, comparing: boolean): Record<DockPresetId, DockPresetBrief> {
  return {
    basics: { question: m.spectate_dock_question_basics(), lookFor: m.spectate_dock_look_for_basics() },
    current: { question: m.spectate_dock_question_current(), lookFor: m.spectate_dock_look_for_current() },
    corners: comparing
      ? { question: m.spectate_dock_question_corners(), lookFor: m.spectate_dock_look_for_corners() }
      : { question: m.spectate_dock_question_corners_single(), lookFor: m.spectate_dock_look_for_corners_single() },
    car: { question: m.spectate_dock_question_car(), lookFor: m.spectate_dock_look_for_car() },
    braking: { question: m.spectate_dock_question_braking(), lookFor: m.spectate_dock_look_for_braking() },
    traction: { question: m.spectate_dock_question_traction(), lookFor: m.spectate_dock_look_for_traction() },
    hybrid: { question: m.spectate_dock_question_hybrid(), lookFor: m.spectate_dock_look_for_hybrid() },
  };
}
