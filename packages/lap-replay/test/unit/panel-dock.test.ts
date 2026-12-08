import { describe, expect, test } from "bun:test";
import { activePageIndex, addPage, visiblePageIndexes, addToDock, deletePage, dockedPanelIds, dockPages, pageLayout, removeFromDock, setActivePage, withActivePage, type DockablePanel, type DockPagePreset } from "../../ui/panel-dock";
import type { ReplayPanelLayout } from "../../contracts/host";

const panels: DockablePanel[] = [{ id: "a" }, { id: "b" }, { id: "c", defaultDocked: false }];
const base: ReplayPanelLayout = { widths: {}, railWidth: null };

describe("dockedPanelIds", () => {
  test("D1: absent docked yields the default set", () => {
    expect(dockedPanelIds(base, panels)).toEqual(["a", "b"]);
  });
  test("D2: present docked is filtered to available panels, order preserved", () => {
    expect(dockedPanelIds({ ...base, docked: ["c", "gone", "a"] }, panels)).toEqual(["c", "a"]);
  });
  test("D3: empty docked is empty", () => {
    expect(dockedPanelIds({ ...base, docked: [] }, panels)).toEqual([]);
  });
});

describe("addToDock", () => {
  test("adds a catalog-only panel", () => {
    expect(addToDock(base, panels, "c").docked).toEqual(["a", "b", "c"]);
  });
  test("is idempotent", () => {
    const layout = { ...base, docked: ["a", "c"] };
    expect(addToDock(layout, panels, "c")).toBe(layout);
  });
  test("appends to an existing order", () => {
    expect(addToDock({ ...base, order: ["b", "c", "a"] }, panels, "c").order).toEqual(["b", "a", "c"]);
  });
  test("keeps ids unavailable in this session", () => {
    expect(addToDock({ ...base, docked: ["gone", "a"] }, panels, "c").docked).toEqual(["gone", "a", "c"]);
  });
});

describe("removeFromDock", () => {
  test("D4: removes from docked and from stacks", () => {
    const next = removeFromDock({ ...base, docked: ["a", "b", "c"], stacks: [["a", "b", "c"]] }, panels, "c");
    expect(next.docked).toEqual(["a", "b"]);
    expect(next.stacks).toEqual([["a", "b"]]);
  });
  test("drops a stack left with one member", () => {
    const next = removeFromDock({ ...base, docked: ["a", "b"], stacks: [["a", "b"]] }, panels, "b");
    expect(next.stacks).toEqual([]);
  });
  test("keeps unavailable ids", () => {
    expect(removeFromDock({ ...base, docked: ["gone", "a", "b"] }, panels, "a").docked).toEqual(["gone", "b"]);
  });
  test("is a no-op when not docked", () => {
    const layout = { ...base, docked: ["a"] };
    expect(removeFromDock(layout, panels, "b")).toBe(layout);
  });
});

const presets: DockPagePreset[] = [{ id: "corners", docked: ["a"] }, { id: "car", docked: ["b"] }];
const page = (docked: string[]) => ({ widths: {}, railWidth: null, docked });

describe("dock pages", () => {
  test("D6: absent pages yields page 1 plus preset pages", () => {
    const pages = dockPages({ ...base, docked: ["c"] }, presets);
    expect(pages.map((p) => p.preset)).toEqual([undefined, "corners", "car"]);
    expect(pages[0]!.docked).toEqual(["c"]);
    expect(pages[2]!.docked).toEqual(["b"]);
  });
  test("preset pages start with the preset's stacked columns in order", () => {
    const stacked: DockPagePreset[] = [{ id: "corners", docked: ["a", "b", "c"], stacks: [["a", "b"]] }];
    const preset = dockPages(base, stacked)[1]!;
    expect(preset.order).toEqual(["a", "b", "c"]);
    expect(preset.stacks).toEqual([["a", "b"]]);
  });
  test("D7: empty pages yields only page 1", () => {
    expect(dockPages({ ...base, pages: [] }, presets)).toHaveLength(1);
  });
  test("D9: out-of-range activePage is page 1", () => {
    expect(activePageIndex({ ...base, activePage: 5 }, presets)).toBe(0);
    expect(activePageIndex({ ...base, pages: [], activePage: 1 }, presets)).toBe(0);
    expect(activePageIndex({ ...base, activePage: 2 }, presets)).toBe(2);
  });
  test("pageLayout returns the active page", () => {
    expect(pageLayout({ ...base, activePage: 1 }, presets).preset).toBe("corners");
  });
  test("withActivePage on page 1 writes top-level and keeps pages", () => {
    const layout = { ...base, pages: [page(["x"])], activePage: 0 };
    const next = withActivePage(layout, presets, { ...page(["a"]), widths: { a: 3 } });
    expect(next.widths).toEqual({ a: 3 });
    expect(next.docked).toEqual(["a"]);
    expect(next.pages).toBe(layout.pages);
    expect(next.activePage).toBe(0);
  });
  test("withActivePage on page N materialises presets and writes that page", () => {
    const next = withActivePage({ ...base, activePage: 2 }, presets, page(["z"]));
    expect(next.pages?.map((p) => p.docked)).toEqual([["a"], ["z"]]);
    expect(next.pages?.[0]?.preset).toBe("corners");
    expect(next.activePage).toBe(2);
  });
  test("addPage appends an empty page and activates it", () => {
    const next = addPage(base, presets);
    expect(next.pages).toHaveLength(3);
    expect(next.pages?.[2]?.docked).toEqual([]);
    expect(next.activePage).toBe(3);
  });
  test("addPage is a no-op at 8 pages", () => {
    const full = { ...base, pages: Array.from({ length: 7 }, () => page([])) };
    expect(addPage(full, presets)).toBe(full);
  });
  test("deletePage(0) is a no-op", () => {
    expect(deletePage(base, presets, 0)).toBe(base);
  });
  test("deleting the active page activates the previous one", () => {
    const next = deletePage({ ...base, activePage: 2 }, presets, 2);
    expect(next.pages?.map((p) => p.preset)).toEqual(["corners"]);
    expect(next.activePage).toBe(1);
  });
  test("deleting a page before the active one shifts activePage", () => {
    const next = deletePage({ ...base, activePage: 2 }, presets, 1);
    expect(next.pages?.map((p) => p.preset)).toEqual(["car"]);
    expect(next.activePage).toBe(1);
  });
  test("setActivePage persists the index", () => {
    expect(setActivePage(base, 2).activePage).toBe(2);
  });
});

describe("visiblePageIndexes", () => {
  const layout: ReplayPanelLayout = {
    ...base,
    pages: [
      { widths: {}, railWidth: null, preset: "corners", docked: [] },
      { widths: {}, railWidth: null, docked: [] },
      { widths: {}, railWidth: null, preset: "hybrid", docked: [] },
      { widths: {}, railWidth: null, preset: "car", docked: [] },
    ],
  };
  test("D13: hides preset pages the game does not offer, keeps real indexes", () => {
    expect(visiblePageIndexes(layout, presets)).toEqual([0, 1, 2, 4]);
  });
  test("shows a preset page once the game offers it", () => {
    expect(visiblePageIndexes(layout, [...presets, { id: "hybrid", docked: [] }])).toEqual([0, 1, 2, 3, 4]);
  });
  test("page 1 and user pages stay visible with no presets", () => {
    expect(visiblePageIndexes(layout, [])).toEqual([0, 2]);
    expect(visiblePageIndexes({ ...base, pages: [] }, presets)).toEqual([0]);
  });
  test("absent pages derive one visible page per offered preset", () => {
    expect(visiblePageIndexes(base, presets)).toEqual([0, 1, 2]);
  });
});
