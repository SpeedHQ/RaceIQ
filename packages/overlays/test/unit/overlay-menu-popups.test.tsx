import { controlLabels, renderWithQueries, screen, testQueryClient, waitFor } from "@raceiq/test-dom";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { OverlayCanvas } from "../../ui/components/OverlayCanvas";
import type { CanvasMonitor, CanvasRect } from "../../ui/lib/overlay-canvas";
import { OverlayApi, layoutOf, placement } from "../support/overlay-api";

initGameAdapters();

const GAME = "ac-evo";
const TOP: CanvasMonitor = { id: "top", x: 0, y: 0, width: 1920, height: 1080, primary: false };
const BOTTOM: CanvasMonitor = { id: "bottom", x: 0, y: 1080, width: 3840, height: 2160, primary: true };
const LEFT_OF_BOTTOM: CanvasMonitor = { id: "left", x: 0, y: 1400, width: 1280, height: 720, primary: false };
const SHIFTED_BOTTOM: CanvasMonitor = { ...BOTTOM, x: 1280 };
const nativeRatio = window.devicePixelRatio;
let api: OverlayApi;

beforeEach(() => {
  api = OverlayApi.install();
  gameStore.actions.setGameId(GAME);
  telemetryStore.setState((state) => ({
    ...state,
    telemetryView: { simulator: GAME, sessionId: 1, identity: {}, motion: {}, timing: {}, fuel: {}, tires: {}, inputs: {}, engine: {}, hybrid: {}, race: {}, session: {}, weather: {}, aero: {}, ers: {}, damage: {}, statusBySemanticId: {} } as unknown as typeof state.telemetryView,
  }));
});
afterEach(() => {
  telemetryStore.actions.clearTelemetry();
  gameStore.actions.setGameId(null);
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: nativeRatio });
});

/** The physical rectangle a `fixed` element is laid out in: its nearest layout-containing ancestor, else the whole canvas window. */
function fixedArea(element: HTMLElement, monitors: readonly CanvasMonitor[], dpr: number): CanvasRect {
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (!parent.style.contain.includes("layout")) continue;
    const { left, top, width, height } = parent.style;
    return { x: parseFloat(left) * dpr, y: parseFloat(top) * dpr, width: parseFloat(width) * dpr, height: parseFloat(height) * dpr };
  }
  return { x: 0, y: 0, width: Math.max(...monitors.map((monitor) => monitor.x + monitor.width)), height: Math.max(...monitors.map((monitor) => monitor.y + monitor.height)) };
}

async function openMenu(monitors: CanvasMonitor[], menuMonitor: CanvasMonitor) {
  api.activate(GAME, "Layout", layoutOf({ ...placement("menu", 100, 100, 200, 60), monitor: menuMonitor.id }));
  const root = createRootRoute({ component: () => <ControlLabelsProvider labels={controlLabels}><OverlayCanvas monitors={monitors} /></ControlLabelsProvider> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory() });
  const { user } = renderWithQueries(<RouterProvider router={router as never} />, testQueryClient());
  await user.click(await waitFor(() => screen.getByRole("button", { name: "Open menu" })));
  return { user };
}

async function openTimeline(monitors: CanvasMonitor[], menuMonitor: CanvasMonitor) {
  const { user } = await openMenu(monitors, menuMonitor);
  await user.click(screen.getByRole("tab", { name: "Race planner" }));
  await user.click(screen.getByRole("button", { name: "Open strategy timeline" }));
  const timeline = await waitFor(() => {
    const dialog = document.querySelector<HTMLElement>("[data-slot='dialog-content']");
    if (!dialog) throw new Error("The timeline is not open");
    return dialog;
  });
  return { timeline, user };
}

describe("popups of the overlay menu", () => {
  for (const { name, monitors, monitor, dpr } of [
    { name: "the bottom one of two stacked monitors", monitors: [TOP, BOTTOM], monitor: BOTTOM, dpr: 1 },
    { name: "the top one of two stacked monitors", monitors: [TOP, BOTTOM], monitor: TOP, dpr: 1 },
    { name: "the bottom monitor of a scaled web view", monitors: [TOP, BOTTOM], monitor: BOTTOM, dpr: 1.5 },
    { name: "a monitor beside one that starts left of it", monitors: [LEFT_OF_BOTTOM, { ...TOP, x: 1280 }, SHIFTED_BOTTOM], monitor: SHIFTED_BOTTOM, dpr: 2 },
  ]) {
    test(`the strategy timeline is laid out in ${name}`, async () => {
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: dpr });
      const { timeline } = await openTimeline(monitors, monitor);
      const { x, y, width, height } = monitor;
      expect(fixedArea(timeline, monitors, dpr)).toEqual({ x, y, width, height });
      const backdrop = document.querySelector<HTMLElement>("[data-slot='dialog-overlay']")!;
      expect(fixedArea(backdrop, monitors, dpr)).toEqual({ x, y, width, height });
      expect(timeline.className).toContain("max-h-[90%]");
      expect(timeline.className).not.toContain("dvh");
    });
  }

  test("Edit layout closes the menu and starts editing on screen", async () => {
    const { user } = await openMenu([TOP, BOTTOM], BOTTOM);
    await user.click(screen.getByRole("button", { name: "Edit layout" }));
    await waitFor(() => expect(api.sent("POST", "/api/overlays/host/editing").map(({ body }) => body)).toEqual([{ editing: true }]));
    expect(screen.queryByRole("dialog", { name: "RaceIQ menu" })).toBeNull();
  });

  test("closing the timeline leaves the menu open", async () => {
    const { user } = await openTimeline([TOP, BOTTOM], BOTTOM);
    await user.click(document.querySelector("[data-slot='dialog-close']")!);
    await waitFor(() => expect(document.querySelector("[data-slot='dialog-content']")).toBeNull());
    expect(screen.getByRole("dialog", { name: "RaceIQ menu" })).toBeDefined();
  });
});
