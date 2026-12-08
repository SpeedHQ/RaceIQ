import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import { useLocalStorage, useMessages } from "../host";
import type { DockPagePreset } from "../panel-dock";
import type { ReplaySession, SpectateController, SpectateSegment } from "../../contracts/spectate";
import {
  availableDockWidgets, dockPresetLabels, dockPresetsForGame, dockWidgetKeys, dockWidgetPanelId, dockWidgetTitles, splitDockWidgetKey,
  type AnalyticsWidget, type DockCategory, type DockWidgetKey, type LiveWidget as LiveWidgetId, type SegmentPlot, type SegmentTrace,
} from "./catalog";
import { DockWidget } from "./DockWidget";
import { LiveWidget } from "./LiveWidgets";
import { SegmentWidget } from "./SegmentWidgets";

export interface DockWidgetsInput {
  pair: ReplaySession;
  controller: SpectateController;
  segments: readonly SpectateSegment[];
}

export interface DockWidgetPanelEntry {
  id: string;
  label: string;
  category: DockCategory;
  open: boolean;
  width: number;
  toggle: (open: boolean) => void;
  content: ReactNode;
  defaultDocked: false;
}

export interface DockWidgetPreset extends DockPagePreset {
  label: string;
}

const NO_PANELS: readonly DockWidgetPanelEntry[] = [];
const NO_PRESETS: readonly DockWidgetPreset[] = [];

/** One dock widget of any kind, re-rendered on every playback publication. */
export function DockWidgetPanel({ pair, controller, segments, widget, title }: DockWidgetsInput & { widget: DockWidgetKey; title: string }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const { kind, name } = splitDockWidgetKey(widget);
  return <div className="h-full overflow-y-auto">
    {kind === "stats" ? <DockWidget pair={pair} segments={segments} snapshot={snapshot} widget={name as AnalyticsWidget} />
      : kind === "live" ? <LiveWidget pair={pair} controller={controller} snapshot={snapshot} widget={name as LiveWidgetId} title={title} />
      : <SegmentWidget pair={pair} segments={segments} snapshot={snapshot} widget={name as SegmentPlot | SegmentTrace} title={title} />}
  </div>;
}

/** Panels for the dock widgets the session recorded channels for, and the per-game page presets built from them. */
export function useDockWidgets(dock: DockWidgetsInput | undefined): { panels: readonly DockWidgetPanelEntry[]; presets: readonly DockWidgetPreset[] } {
  const m = useMessages();
  const single = dock ? dock.pair.b === null : false;
  const prefix = single ? "replay" : "spectate";
  const [open, setOpen] = useLocalStorage<string[]>(single ? "replay-analytics-open" : "spectate-analytics-open", []);
  const pair = dock?.pair, controller = dock?.controller, segments = dock?.segments;
  const available = useMemo(() => pair ? availableDockWidgets(pair) : null, [pair]);
  const presets = useMemo(() => {
    if (!pair || !available) return NO_PRESETS;
    const labels = dockPresetLabels(m);
    return dockPresetsForGame(pair.gameId).map(({ id: presetId, columns }): DockWidgetPreset => {
      const shown = columns.map((column) => column.filter((widget) => available.has(widget)).map((widget) => dockWidgetPanelId(prefix, widget))).filter((column) => column.length > 0);
      return { id: presetId, label: labels[presetId], docked: shown.flat(), stacks: shown.filter((column) => column.length > 1) };
    });
  }, [prefix, m, pair, available]);
  if (!pair || !controller || !segments || !available) return { panels: NO_PANELS, presets };
  const titles = dockWidgetTitles(m);
  const panels = dockWidgetKeys.filter((widget) => available.has(widget)).map((widget): DockWidgetPanelEntry => {
    const id = dockWidgetPanelId(prefix, widget);
    return {
      id, label: titles[widget], category: splitDockWidgetKey(widget).kind, defaultDocked: false, open: open.includes(id), width: 384,
      toggle: (next) => setOpen((current) => next ? [...current.filter((item) => item !== id), id] : current.filter((item) => item !== id)),
      content: <DockWidgetPanel pair={pair} controller={controller} segments={segments} widget={widget} title={titles[widget]} />,
    };
  });
  return { panels, presets };
}
