import { useMemo, useSyncExternalStore, type ReactNode } from "react";
import { useLocalStorage } from "@raceiq/client-platform/hooks/useLocalStorage";
import { m } from "@raceiq/client-platform/messages";
import type { DockPagePreset } from "../panel-dock";
import { isLapComplete } from "../spectate-frames";
import type { ReplaySession, SpectateController, SpectateSegment } from "@raceiq/lap-replay-contracts";
import {
  availableDockWidgets, dockPresetBriefs, dockPresetLabels, dockPresetsForGame, dockWidgetKeys, dockWidgetPanelId, dockWidgetSize, dockWidgetTitles, splitDockWidgetKey,
  type AnalyticsWidget, type BasicsWidget as BasicsWidgetId, type DockCategory, type DockWidgetKey, type LiveWidget as LiveWidgetId, type SegmentPlot, type SegmentTrace,
} from "./catalog";
import { BasicsWidget } from "./BasicsWidgets";
import { DockLapKey, DockScope } from "./DockScope";
import { DockWidget } from "./DockWidget";
import { LiveWidget } from "./LiveWidgets";
import { SegmentWidget } from "./SegmentWidgets";

export interface DockWidgetsInput {
  pair: ReplaySession;
  controller: SpectateController;
  segments: readonly SpectateSegment[];
}

interface DockWidgetPanelEntry {
  id: string;
  label: string;
  category: DockCategory;
  open: boolean;
  width: number;
  toggle: (open: boolean) => void;
  content: ReactNode;
  grow: number;
  minHeight: number;
  /** Describes the section under the cursor, so a page showing it carries the section header. */
  scoped: boolean;
  defaultDocked: false;
}

interface DockWidgetPreset extends DockPagePreset {
  label: string;
  /** The driving problem the page answers, and what on it shows the answer. */
  question: string;
  lookFor: string;
}

const NO_PANELS: readonly DockWidgetPanelEntry[] = [];
const NO_PRESETS: readonly DockWidgetPreset[] = [];

/** One dock widget of any kind, re-rendered on every playback publication. */
export function DockWidgetPanel({ pair, controller, segments, widget, title }: DockWidgetsInput & { widget: DockWidgetKey; title: string }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  const { kind, name } = splitDockWidgetKey(widget);
  if (kind !== "live" && !isLapComplete(pair.a)) return <p className="p-3 text-app-detail text-app-text-muted">{m.spectate_whole_lap_loading()}</p>;
  return kind === "basics" ? <BasicsWidget pair={pair} controller={controller} segments={segments} snapshot={snapshot} widget={name as BasicsWidgetId} />
    : kind === "stats" ? <DockWidget pair={pair} segments={segments} snapshot={snapshot} widget={name as AnalyticsWidget} />
    : kind === "live" ? <LiveWidget pair={pair} controller={controller} snapshot={snapshot} widget={name as LiveWidgetId} title={title} />
    : <SegmentWidget pair={pair} segments={segments} snapshot={snapshot} widget={name as SegmentPlot | SegmentTrace} title={title} />;
}

/** Panels for the dock widgets the session recorded channels for, the per-game page presets built from them, and the section header their pages share. */
export function useDockWidgets(dock: DockWidgetsInput | undefined): { panels: readonly DockWidgetPanelEntry[]; presets: readonly DockWidgetPreset[]; scope: ReactNode; lapKey: ReactNode | null } {
  const single = dock ? dock.pair.b === null : false;
  const prefix = single ? "replay" : "spectate";
  const [open, setOpen] = useLocalStorage<string[]>(single ? "replay-analytics-open" : "spectate-analytics-open", []);
  const pair = dock?.pair, controller = dock?.controller, segments = dock?.segments;
  const available = useMemo(() => pair ? availableDockWidgets(pair) : null, [pair]);
  const presets = useMemo(() => {
    if (!pair || !available) return NO_PRESETS;
    const labels = dockPresetLabels(m), briefs = dockPresetBriefs(m, !single);
    return dockPresetsForGame(pair.gameId, !single).map(({ id: presetId, columns }): DockWidgetPreset => {
      const shown = columns.map((column) => column.filter((widget) => available.has(widget)).map((widget) => dockWidgetPanelId(prefix, widget))).filter((column) => column.length > 0);
      return { id: presetId, label: labels[presetId], ...briefs[presetId], docked: shown.flat(), stacks: shown.filter((column) => column.length > 1) };
    });
  }, [prefix, single, pair, available]);
  if (!pair || !controller || !segments || !available) return { panels: NO_PANELS, presets, scope: null, lapKey: null };
  const titles = dockWidgetTitles(m);
  const panels = dockWidgetKeys.filter((widget) => available.has(widget)).map((widget): DockWidgetPanelEntry => {
    const id = dockWidgetPanelId(prefix, widget);
    const kind = splitDockWidgetKey(widget).kind;
    return {
      id, label: titles[widget], category: kind, defaultDocked: false, ...dockWidgetSize(widget, !single), scoped: kind !== "live", open: open.includes(id), width: 384,
      toggle: (next) => setOpen((current) => next ? [...current.filter((item) => item !== id), id] : current.filter((item) => item !== id)),
      content: <DockWidgetPanel pair={pair} controller={controller} segments={segments} widget={widget} title={titles[widget]} />,
    };
  });
  return { panels, presets, scope: isLapComplete(pair.a) ? <DockScope pair={pair} controller={controller} segments={segments} /> : null, lapKey: single ? null : <DockLapKey /> };
}
