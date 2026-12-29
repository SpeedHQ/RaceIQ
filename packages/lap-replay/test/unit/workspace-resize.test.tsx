import { fireEvent, screen } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { AI, DATA, INSIGHTS, TELEMETRY, openWorkspace, ownPage, settingsServer, slide } from "../support/workspace-dock";

const WINDOW = 1600;
const edge = (name = "Resize panels") => screen.getByRole("separator", { name });
const value = (separator: Element, limit: "now" | "min" | "max" = "now") => Number(separator.getAttribute(`aria-value${limit}`));
const rail = () => Number.parseFloat(document.querySelector<HTMLElement>("[data-panel-rail]")!.style.width);
const column = (id: string) => Number.parseFloat(document.querySelector<HTMLElement>(`[data-panel-column="${id}"]`)!.style.width);
const press = async (page: { flush: () => Promise<void> }, separator: Element, key: "ArrowLeft" | "ArrowRight", times = 1) => {
  for (let step = 0; step < times; step++) fireEvent.keyDown(separator, { key });
  await page.flush();
};

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

test("the outer edge sizes the whole rail by pointer and keyboard, and its width survives re-docking and a reload", async () => {
  const server = settingsServer(ownPage([TELEMETRY]));
  const page = await openWorkspace(server, { width: WINDOW });
  const initial = rail();
  expect(initial).toBeLessThanOrEqual(WINDOW / 2);
  await slide(edge(), { x: initial - 900 });
  expect(rail()).toBe(900);
  expect(column(TELEMETRY)).toBe(900);
  expect(server.saved()!.railWidth).toBe(900);

  await page.run("Edit dock");
  await page.press("Remove Telemetry");
  expect(rail()).toBe(0);
  await page.press("Add Telemetry");
  await page.press("Done");
  expect(rail()).toBe(900);
  const again = await page.reload({ freshBrowser: true });
  expect(rail()).toBe(900);

  await press(again, edge(), "ArrowRight");
  expect(rail()).toBe(880);
  await press(again, edge(), "ArrowLeft", 2);
  expect(rail()).toBe(920);
});

test("the rail stops at its limits and leaves the scene at least 320 pixels", async () => {
  const page = await openWorkspace(settingsServer(ownPage([TELEMETRY])), { width: WINDOW });
  await slide(edge(), { x: -5_000 });
  expect(rail()).toBe(value(edge(), "max"));
  expect(rail()).toBeLessThanOrEqual(WINDOW - 320);
  await slide(edge(), { x: 5_000 });
  expect(rail()).toBe(value(edge(), "min"));
  await press(page, edge(), "ArrowRight");
  expect(rail()).toBe(value(edge(), "min"));
});

test("an inner edge sizes only the column on its left", async () => {
  const server = settingsServer(ownPage([TELEMETRY, DATA]));
  const page = await openWorkspace(server, { width: WINDOW });
  const inner = () => edge("Resize Telemetry and Data");
  const before = { rail: rail(), left: column(TELEMETRY), right: column(DATA) };
  await slide(inner(), { x: 10 });
  expect(column(TELEMETRY)).toBe(before.left + 10);
  await press(page, inner(), "ArrowLeft");
  expect(column(TELEMETRY)).toBe(Math.max(before.left - 10, value(inner(), "min")));
  await slide(inner(), { x: 5_000 });
  expect(column(TELEMETRY)).toBe(value(inner(), "max"));
  await slide(inner(), { x: -5_000 });
  expect(column(TELEMETRY)).toBe(value(inner(), "min"));
  expect(column(DATA)).toBe(before.right);
  expect(rail()).toBe(before.rail);
});

test("the last column has its own edge, and every width returns after a reload", async () => {
  const server = settingsServer(ownPage([TELEMETRY, DATA]));
  const page = await openWorkspace(server, { width: WINDOW });
  const last = () => edge("Resize Data");
  await slide(last(), { x: 60 });
  const before = { rail: rail(), left: column(TELEMETRY), right: column(DATA) };
  await press(page, last(), "ArrowLeft");
  expect(column(DATA)).toBe(before.right - 20);
  await slide(last(), { x: -10 });
  expect(column(DATA)).toBe(before.right - 30);
  expect(column(TELEMETRY)).toBe(before.left);
  expect(rail()).toBe(before.rail);
  await page.reload({ freshBrowser: true });
  expect({ rail: rail(), left: column(TELEMETRY), right: column(DATA) }).toEqual({ ...before, right: before.right - 30 });
});

test("a cancelled resize stops following the pointer", async () => {
  await openWorkspace(settingsServer(ownPage([TELEMETRY])), { width: WINDOW });
  const before = rail();
  await slide(edge(), { x: -40 }, { release: "pointerCancel" });
  fireEvent.pointerMove(edge(), { pointerId: 1, clientX: 100 });
  expect(rail()).toBe(before + 40);
});

test("the AI column keeps one width on every page", async () => {
  const server = settingsServer(ownPage([TELEMETRY], { name: "One", pages: [{ widths: {}, railWidth: null, docked: [DATA], order: [DATA], name: "Two" }] }));
  const page = await openWorkspace(server, { width: WINDOW });
  await page.press("AI Analysis");
  const width = () => Number.parseFloat(document.querySelector<HTMLElement>(`[data-panel-pinned="${AI}"]`)!.style.width);
  const before = width();
  await slide(edge("Resize AI Analysis"), { x: -40 });
  expect(width()).toBe(before + 40);
  await press(page, edge("Resize AI Analysis"), "ArrowRight");
  expect(width()).toBe(before + 20);
  await page.openPage("Two");
  expect(width()).toBe(before + 20);
});

test("many panels in a small window still leave half of it to the scene", async () => {
  await openWorkspace(settingsServer(ownPage([TELEMETRY, DATA, INSIGHTS])), { width: 900 });
  expect(rail()).toBeLessThanOrEqual(900 - 320);
  expect(column(TELEMETRY) + column(DATA) + column(INSIGHTS)).toBeGreaterThan(rail());
});
