import { describe, expect, test } from "bun:test";
import { CLASSIC_PRESET, MAX_DOCK_PAGES, activePageIndex, addPage, adoptNewPresets, visiblePageIndexes, addToDock, deletePage, dockedPanelIds, dockPages, duplicatePage, movePage, pageLayout, removeFromDock, removedPresets, renamePage, restorePreset, restorePresets, setActivePage, uniquePageName, withActivePage, type DockablePanel, type DockPagePreset } from "../../ui/panel-dock";
import type { ReplayPanelLayout } from "../../contracts/host";

const panels: DockablePanel[] = [{ id: "a" }, { id: "b" }, { id: "c", defaultDocked: false }];
const base: ReplayPanelLayout = { widths: {}, railWidth: null };
/** A layout saved since the Classic page existed, whose page 1 is the user's own. */
const current: ReplayPanelLayout = { ...base, knownPresets: [CLASSIC_PRESET] };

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

describe("adoptNewPresets", () => {
  const offered: DockPagePreset[] = [CLASSIC_PRESET, "basics", "corners", "car", "braking"].map((id) => ({ id, docked: [id] }));
  const saved = (...ids: (string | undefined)[]) => ids.map((preset) => ({ widths: {}, railWidth: null, docked: [], preset }));
  test("a layout with no saved pages is left to follow the presets", () => {
    expect(adoptNewPresets(base, offered)).toBe(base);
  });
  test("premade pages added since the save are inserted in preset order, keeping the open page open", () => {
    const next = adoptNewPresets({ ...base, pages: saved("corners", undefined, "car"), activePage: 3 }, offered);
    expect([next.preset, ...next.pages!.map((page) => page.preset)]).toEqual([CLASSIC_PRESET, "basics", "corners", undefined, "car", "braking"]);
    expect(dockPages(next, offered)[1]?.docked).toEqual(["basics"]);
    expect(next.activePage).toBe(4);
  });
  test("a premade page the user deleted is not added back", () => {
    const adopted = adoptNewPresets({ ...base, pages: saved("corners", "car") }, offered);
    const deleted = deletePage(adopted, offered, 0);
    expect(deleted.pages?.map((page) => page.preset)).toEqual(["corners", "car", "braking"]);
    expect(adoptNewPresets(deleted, offered)).toBe(deleted);
  });
  test("pages deleted from a layout that never saved a page list stay deleted", () => {
    const deleted = deletePage(base, offered, 1);
    expect(adoptNewPresets(deleted, offered)).toBe(deleted);
  });
  test("a full dock takes no more pages", () => {
    const full = { ...base, pages: saved(...Array.from({ length: MAX_DOCK_PAGES - 1 }, () => undefined)) };
    expect(adoptNewPresets(full, offered)).toBe(full);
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
    const pages = dockPages({ ...current, docked: ["c"] }, presets);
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
  test("withActivePage on a premade page keeps only its sizing, so it keeps following its preset", () => {
    const next = withActivePage({ ...base, activePage: 2 }, presets, { widths: { b: 400 }, railWidth: 500, docked: ["z"], stacks: [["z", "b"]], preset: "car" });
    expect(next.pages?.[1]).toEqual({ widths: { b: 400 }, railWidth: 500, heights: undefined, preset: "car" });
    const changed: DockPagePreset[] = [{ id: "corners", docked: ["b", "c"], stacks: [["b", "c"]] }, { id: "car", docked: ["a"] }];
    const shown = dockPages(next, changed);
    expect(shown[1]?.stacks).toEqual([["b", "c"]]);
    expect(shown[2]?.docked).toEqual(["a"]);
    expect(shown[2]?.widths).toEqual({ b: 400 });
  });
  test("a premade page rearranged before pages were read-only becomes the user's own page", () => {
    const legacy = { ...base, pages: [{ widths: {}, railWidth: null, docked: ["z"], preset: "car", edited: true }] };
    const shown = dockPages(legacy, presets)[1]!;
    expect(shown.preset).toBeUndefined();
    expect(shown.docked).toEqual(["z"]);
    expect(removedPresets(legacy, presets).map((preset) => preset.id)).toEqual(["corners", "car"]);
  });
  test("duplicatePage copies a premade page's current panels as an editable page after it and opens it", () => {
    const stacked: DockPagePreset[] = [{ id: "corners", docked: ["a", "b"], stacks: [["a", "b"]] }, { id: "car", docked: ["b"] }];
    const next = duplicatePage({ ...base, activePage: 1 }, stacked, 1, "Corners copy");
    expect(next.pages?.map((p) => p.preset)).toEqual(["corners", undefined, "car"]);
    expect(next.pages?.[1]?.name).toBe("Corners copy");
    expect(next.activePage).toBe(2);
    const copy = pageLayout(next, stacked);
    expect(copy.docked).toEqual(["a", "b"]);
    expect(copy.stacks).toEqual([["a", "b"]]);
    const edited = withActivePage(next, stacked, { ...copy, docked: ["a"] });
    expect(dockPages(edited, stacked)[2]?.docked).toEqual(["a"]);
    expect(dockPages(edited, stacked)[1]?.docked).toEqual(["a", "b"]);
  });
  test("duplicatePage copies page 1, stores the given name and is a no-op at the page limit", () => {
    const next = duplicatePage({ ...current, docked: ["c"], name: "Old" }, presets, 0, "New");
    expect(next.pages?.map((p) => [p.preset, p.docked, p.name])).toEqual([[undefined, ["c"], "New"], ["corners", undefined, undefined], ["car", undefined, undefined]]);
    const full = { ...base, pages: Array.from({ length: MAX_DOCK_PAGES - 1 }, () => page([])) };
    expect(duplicatePage(full, presets, 0, "x")).toBe(full);
  });
  test("a deleted premade page can be restored in preset order and stays deleted until then", () => {
    const deleted = deletePage(current, presets, 1);
    expect(removedPresets(deleted, presets).map((preset) => preset.id)).toEqual(["corners"]);
    const restored = restorePreset({ ...deleted, pages: [page([]), ...deleted.pages!] }, presets, "corners");
    expect([restored.preset, ...restored.pages!.map((p) => p.preset)]).toEqual(["corners", undefined, undefined, "car"]);
    expect(restored.activePage).toBe(0);
    expect(removedPresets(restored, presets)).toEqual([]);
    expect(restorePreset(restored, presets, "corners")).toBe(restored);
    expect(restorePreset(deleted, presets, "hybrid")).toBe(deleted);
  });
  test("addPage appends a named empty page and activates it", () => {
    const next = addPage(base, presets, "Mine");
    expect(next.pages).toHaveLength(3);
    expect(next.pages?.[2]).toMatchObject({ docked: [], name: "Mine" });
    expect(next.activePage).toBe(3);
  });
  test("addPage is a no-op at the page limit", () => {
    const full = { ...base, pages: Array.from({ length: MAX_DOCK_PAGES - 1 }, () => page([])) };
    expect(addPage(full, presets, "x")).toBe(full);
  });
  test("a stored name survives deleting another page", () => {
    const named = addPage(current, presets, "Mine");
    const next = deletePage(named, presets, 1);
    expect(next.pages?.map((p) => p.name)).toEqual([undefined, "Mine"]);
  });
  test("uniquePageName skips taken names case-insensitively and honours start", () => {
    const name = (n: number) => `Page ${n}`;
    expect(uniquePageName(["page 1", " PAGE 2 "], name)).toBe("Page 3");
    expect(uniquePageName(["Page 1"], name, 2)).toBe("Page 2");
    expect(uniquePageName([], name, 5)).toBe("Page 5");
  });
  test("renamePage trims, cuts to 40 characters, and ignores empty names, premade pages and bad indexes", () => {
    const layout = { ...current, pages: [page([]), page([])].map((p, i) => i ? p : { ...p, preset: "corners" }) };
    const renamed = renamePage(layout, presets, 2, `  ${"x".repeat(50)}  `);
    expect(renamed.pages?.[1]?.name).toBe("x".repeat(40));
    expect(renamePage(layout, presets, 2, "   ")).toBe(layout);
    expect(renamePage(layout, presets, 1, "Nope")).toBe(layout);
    expect(renamePage(layout, presets, 9, "Nope")).toBe(layout);
  });
  describe("movePage", () => {
    const layout: ReplayPanelLayout = { ...current, docked: ["p1"], pages: [page(["p2"]), page(["p3"])], activePage: 1 };
    const order = (l: ReplayPanelLayout) => dockPages(l, presets).map((p) => p.docked?.[0]);
    test("reorders and the active page follows when it is the moved page", () => {
      const next = movePage(layout, presets, 1, 2);
      expect(order(next)).toEqual(["p1", "p3", "p2"]);
      expect(next.activePage).toBe(2);
    });
    test("the active page follows when another page moves across it", () => {
      const next = movePage(layout, presets, 2, 0);
      expect(order(next)).toEqual(["p3", "p1", "p2"]);
      expect(next.activePage).toBe(2);
      expect(pageLayout(next, presets).docked).toEqual(["p2"]);
      expect(movePage(layout, presets, 0, 2).activePage).toBe(0);
    });
    test("moving into and out of position 0 keeps the layout's known presets", () => {
      const into = movePage(layout, presets, 2, 0);
      expect(into.docked).toEqual(["p3"]);
      expect(into.knownPresets).toContain(CLASSIC_PRESET);
      const out = movePage(layout, presets, 0, 2);
      expect(out.docked).toEqual(["p2"]);
      expect(out.pages?.map((p) => p.docked)).toEqual([["p3"], ["p1"]]);
      expect(out.knownPresets).toContain(CLASSIC_PRESET);
    });
    test("a page of a preset the game does not offer stays stored and visible pages keep real indexes", () => {
      const hidden: ReplayPanelLayout = { ...current, docked: ["p1"], pages: [{ ...page([]), preset: "hybrid" }, page(["p3"])] };
      const next = movePage(hidden, presets, 2, 1);
      expect(next.pages?.map((p) => p.preset)).toEqual([undefined, "hybrid"]);
      expect(next.pages?.[0]?.docked).toEqual(["p3"]);
      expect(visiblePageIndexes(next, presets)).toEqual([0, 1]);
    });
    test("no-op for equal or out-of-range positions", () => {
      expect(movePage(layout, presets, 1, 1)).toBe(layout);
      expect(movePage(layout, presets, 1, 3)).toBe(layout);
      expect(movePage(layout, presets, -1, 0)).toBe(layout);
    });
  });
  describe("restorePresets", () => {
    test("restores every deleted premade page in preset order and keeps the active page", () => {
      const layout: ReplayPanelLayout = { ...current, docked: ["p1"], pages: [page(["x"])], activePage: 1 };
      const next = restorePresets(layout, presets);
      expect([next.preset, ...next.pages!.map((p) => p.preset)]).toEqual(["corners", "car", undefined, undefined]);
      expect(pageLayout(next, presets).docked).toEqual(["x"]);
      expect(removedPresets(next, presets)).toEqual([]);
    });
    test("stops at the page limit", () => {
      const full: ReplayPanelLayout = { ...current, pages: Array.from({ length: MAX_DOCK_PAGES - 2 }, () => page([])) };
      const next = restorePresets(full, presets);
      expect(dockPages(next, presets)).toHaveLength(MAX_DOCK_PAGES);
      expect(removedPresets(next, presets).map((preset) => preset.id)).toEqual(["car"]);
    });
    test("is a no-op when no premade page is missing", () => {
      expect(restorePresets(base, presets)).toBe(base);
    });
  });
  test("deletePage removes page 1 too, but never the last page", () => {
    const next = deletePage({ ...base, preset: "corners" }, presets, 0);
    expect([next.preset, ...next.pages!.map((p) => p.preset)]).toEqual(["car"]);
    expect(next.activePage).toBe(0);
    expect(deletePage(next, presets, 0)).toBe(next);
    expect(restorePreset(next, presets, "corners").preset).toBe("corners");
  });
  test("a layout saved before Classic reads its untouched page 1 as Classic and keeps a rearranged one open after it", () => {
    const withClassic: DockPagePreset[] = [{ id: CLASSIC_PRESET, docked: ["a", "b"] }, ...presets];
    const untouched: ReplayPanelLayout = { widths: { a: 300 }, railWidth: 400 };
    expect(dockPages(untouched, withClassic).map((p) => p.preset)).toEqual([CLASSIC_PRESET, "corners", "car"]);
    expect(dockPages(untouched, withClassic)[0]).toMatchObject({ widths: { a: 300 }, railWidth: 400, docked: ["a", "b"] });

    const custom: ReplayPanelLayout = { widths: {}, railWidth: null, docked: ["c"], pages: [page(["x"])], knownPresets: ["corners", "car"] };
    expect(dockPages(custom, withClassic).map((p) => p.docked)).toEqual([["a", "b"], ["c"], ["x"]]);
    expect(activePageIndex(custom, withClassic)).toBe(1);
    expect(adoptNewPresets(custom, withClassic)).toBe(custom);
    const switched = setActivePage(custom, withClassic, 0);
    expect(switched).toMatchObject({ preset: CLASSIC_PRESET, activePage: 0 });
    expect(switched.pages?.map((p) => p.docked)).toEqual([["c"], ["x"]]);
    expect(switched.knownPresets).toContain(CLASSIC_PRESET);

    const classicDeleted: ReplayPanelLayout = { widths: {}, railWidth: null, docked: ["c"], knownPresets: [CLASSIC_PRESET] };
    expect(dockPages(classicDeleted, withClassic).map((p) => p.docked)).toEqual([["c"], ["a"], ["b"]]);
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
    expect(setActivePage(base, presets, 2).activePage).toBe(2);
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
