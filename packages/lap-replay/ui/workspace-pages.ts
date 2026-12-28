import { m } from "@raceiq/client-platform/messages";
import type { ReplayPanelLayout } from "@raceiq/shared/platform/runtime/display-settings";
import { activePageIndex, dockPages, uniquePageName, visiblePageIndexes } from "./panel-dock";
import type { WorkspacePagePreset } from "./workspace-layout";

export interface PageTab {
  index: number;
  question?: string;
  shortcut?: string;
  locked: boolean;
  label: string;
}
export interface WorkspacePages {
  activeIndex: number;
  activePreset: WorkspacePagePreset | undefined;
  count: number;
  tabs: PageTab[];
}

export function workspacePages(layout: ReplayPanelLayout, presets: readonly WorkspacePagePreset[], narrow: boolean): WorkspacePages {
  const pages = dockPages(layout, presets);
  const activeIndex = activePageIndex(layout, presets);
  const tabs = visiblePageIndexes(layout, presets).map((index, position): PageTab => {
    const preset = presets.find((item) => item.id === pages[index]!.preset);
    return { index, question: preset?.question, shortcut: narrow || position > 9 ? undefined : `Alt+${(position + 1) % 10}`, locked: !!preset, label: preset?.label ?? (pages[index]!.name?.trim() || m.spectate_dock_page({ number: position + 1 })) };
  });
  return { activeIndex, activePreset: presets.find((preset) => preset.id === pages[activeIndex]?.preset), count: pages.length, tabs };
}

export function pageLabel(tabs: readonly PageTab[], index: number) {
  return tabs.find((tab) => tab.index === index)?.label;
}
export function newPageName(tabs: readonly PageTab[]) {
  return uniquePageName(tabs.map((tab) => tab.label), (n) => m.spectate_dock_page({ number: n }), tabs.length + 1);
}
export function copiedPageName(tabs: readonly PageTab[], index: number) {
  const source = pageLabel(tabs, index) ?? "";
  return uniquePageName(tabs.map((tab) => tab.label), (n) => {
    const make = (name: string) => n === 1 ? m.spectate_dock_page_copy({ name }) : m.spectate_dock_page_copy_numbered({ name, number: n });
    return make(source.slice(0, Math.max(0, 40 - make("").length)).trimEnd());
  });
}
