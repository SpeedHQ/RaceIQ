import { fireEvent, screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { AI, CAR, DATA, INSIGHTS, POINTER, TELEMETRY, drag, openWorkspace, ownPage, setViewport, settingsServer, slide, titleBar } from "../support/workspace-dock";
import { replayView } from "../support/workspace-replay";
import { lapMeta, recording } from "../support/workspace-session";

const RESET = "Reset panel layout";
const COMPARE = "spectate-panel-width", REPLAY = "replay-panel-width";
const rail = () => Number.parseFloat(document.querySelector<HTMLElement>("[data-panel-rail]")!.style.width);
const edge = (name = "Resize panels") => screen.getByRole("separator", { name });
const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? "null");
const arranged = () => ownPage([DATA, TELEMETRY], { widths: { [TELEMETRY]: 500, [AI]: 600, gone: 400 }, railWidth: 900, order: ["gone", DATA, TELEMETRY], heights: { gone: 2 }, name: "One" });

async function defaultRail(docked: readonly string[]) {
  const page = await openWorkspace(settingsServer(ownPage(docked)));
  const width = rail();
  page.unmount();
  localStorage.clear();
  return width;
}

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

test("a reset returns sizes and order to the defaults on every page, keeps the pages, and survives a reload", async () => {
  const initial = await defaultRail([TELEMETRY, DATA]);
  const server = settingsServer({ ...arranged(), pages: [{ widths: { [CAR]: 500 }, railWidth: 700, docked: [INSIGHTS, CAR], order: [INSIGHTS, CAR], stacks: [[INSIGHTS, CAR]], name: "Two" }] });
  const page = await openWorkspace(server);
  expect(page.columns()).toEqual([[DATA], [TELEMETRY]]);
  expect(rail()).toBe(900);

  await page.run(RESET);
  expect(page.columns()).toEqual([[TELEMETRY], [DATA]]);
  expect(rail()).toBe(initial);
  expect(document.querySelector("[data-dock-status]")!.textContent).toBe("Panel layout reset");
  expect(JSON.stringify(server.saved())).not.toContain("gone");
  expect(stored(`${COMPARE}-desktop`)).toMatchObject({ widths: {}, railWidth: null });

  const again = await page.reload();
  expect(again.columns()).toEqual([[TELEMETRY], [DATA]]);
  expect(rail()).toBe(initial);
  await again.openPage("Two");
  expect(again.pageNames()).toEqual(["One", "Two"]);
  expect(again.columns()).toEqual([[CAR], [INSIGHTS]]);
});

test("a layout stored before layouts lived in settings does not come back after a reset", async () => {
  localStorage.setItem(COMPARE, JSON.stringify({ widths: { [TELEMETRY]: 500 }, railWidth: 900, order: [DATA, TELEMETRY] }));
  const page = await openWorkspace(settingsServer());
  expect(page.columns()[0]).toEqual([DATA]);
  await page.run(RESET);
  const defaults = [[TELEMETRY], [CAR], [DATA], [INSIGHTS]];
  expect(page.columns()).toEqual(defaults);
  expect(page.pageNames()).toEqual(["Overview"]);
  expect(localStorage.getItem(COMPARE)).toBeNull();
  expect((await page.reload()).columns()).toEqual(defaults);
});

test("resetting a replay leaves the comparison layout, the open panels and the playhead alone", async () => {
  const telemetry = "replay-telemetry-panel", data = "replay-data-panel";
  const server = settingsServer(ownPage([data, telemetry], { widths: { [telemetry]: 500 }, railWidth: 900 }), REPLAY);
  const comparison = arranged();
  server.layouts[COMPARE] = comparison;
  for (const key of [COMPARE, `${COMPARE}-desktop`]) localStorage.setItem(key, JSON.stringify(comparison));
  const page = await openWorkspace(server, { content: replayView({ gameId: "fm-2023", lap: lapMeta(1), replay: recording() }) });
  fireEvent.change(screen.getByRole("slider", { name: "Replay position" }), { target: { value: "4" } });
  const openFlags = () => Object.fromEntries(Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)!)
    .filter((key) => key.endsWith("-open")).sort().map((key) => [key, localStorage.getItem(key)]));
  const before = openFlags();
  expect(before["replay-telemetry-open"]).toBe("true");
  expect(page.columns()).toEqual([[data], [telemetry]]);

  await page.run(RESET);
  expect(page.columns()).toEqual([[telemetry], [data]]);
  expect(server.saved(REPLAY)).toMatchObject({ widths: {}, railWidth: null });
  expect(server.saved(COMPARE)).toBe(comparison);
  for (const key of [COMPARE, `${COMPARE}-desktop`]) expect(stored(key)).toEqual(comparison);
  expect(openFlags()).toEqual(before);
  expect(Number(document.querySelector<HTMLElement>("[data-spectate-playback]")!.dataset.time)).toBe(4);
});

test("fixed pages ignore the driver's own saved pages and offer no way to change them", async () => {
  const server = settingsServer(ownPage(["replay-data-panel"], { name: "Mine" }), REPLAY);
  const page = await openWorkspace(server, { content: replayView({ gameId: "fm-2023", lap: lapMeta(1), replay: recording(), customPages: false }) });
  expect(page.pageNames()).toContain("Timings");
  expect(page.pageNames().includes("Mine")).toBe(false);
  expect(document.querySelector("[data-dock-actions]")).toBeNull();
  await page.openPage("Timings");
  expect(page.columns()).toEqual([["replay-segments-panel"]]);
  expect(server.saved(REPLAY)).toMatchObject({ docked: ["replay-data-panel"] });
});

test("a reset still works when the browser refuses to store it", async () => {
  const server = settingsServer(arranged());
  const page = await openWorkspace(server);
  const storage = localStorage;
  const full = {
    getItem: (key: string) => storage.getItem(key),
    removeItem: (key: string) => storage.removeItem(key),
    setItem: () => { throw new Error("quota"); },
  };
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: full });
  try {
    await page.run(RESET);
  } finally {
    Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: storage });
  }
  expect(page.columns()).toEqual([[TELEMETRY], [DATA]]);
  expect(server.saved()).toMatchObject({ widths: {}, railWidth: null });
  expect(localStorage.getItem(`${COMPARE}-desktop`)).toBeNull();
});

test("a reset during a resize ends it, so releasing the pointer keeps the defaults", async () => {
  const initial = await defaultRail([TELEMETRY]);
  const server = settingsServer(ownPage([TELEMETRY]));
  const page = await openWorkspace(server);
  await slide(edge(), { x: -40 });
  expect(rail()).toBe(initial + 40);
  fireEvent.pointerDown(edge(), { ...POINTER, clientX: 500 });
  fireEvent.pointerMove(edge(), { ...POINTER, clientX: 400 });
  expect(rail()).toBe(initial + 140);
  await page.run(RESET);
  fireEvent.pointerMove(edge(), { ...POINTER, clientX: 300 });
  fireEvent.pointerUp(edge(), POINTER);
  await page.flush();
  expect(rail()).toBe(initial);
  expect(server.saved()).toMatchObject({ widths: {}, railWidth: null });
});

test("a reset while a panel is dragged drops nothing", async () => {
  const page = await openWorkspace(settingsServer(ownPage([TELEMETRY, DATA])));
  await drag(titleBar(DATA), titleBar(TELEMETRY), { at: 0, cancel: () => page.run(RESET) });
  expect(page.columns()).toEqual([[TELEMETRY], [DATA]]);
});

test("a reset on a phone keeps the phone layout, and the defaults show once the window widens", async () => {
  const initial = await defaultRail([TELEMETRY, DATA]);
  const page = await openWorkspace(settingsServer(arranged()), { width: 390 });
  expect(page.titleBars()).toEqual([DATA, TELEMETRY]);
  await page.run(RESET);
  expect(page.titleBars()).toEqual([TELEMETRY, DATA]);
  expect(screen.queryAllByRole("separator")).toEqual([]);
  setViewport(1600);
  await page.flush();
  expect(rail()).toBe(initial);
});
