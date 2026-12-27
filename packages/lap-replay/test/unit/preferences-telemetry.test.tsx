import { fireEvent, screen, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createSpectateController } from "../../ui/spectate-replay";
import { CAR, DATA, TELEMETRY, openWorkspace, ownPage, settingsServer } from "../support/workspace-dock";
import { compareView } from "../support/workspace-replay";
import { replaySession } from "../support/workspace-session";

const page2 = (docked: readonly string[], name: string) => ({ widths: {}, railWidth: null, docked: [...docked], order: [...docked], name });

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

async function openCompare(pages: readonly (readonly string[])[], options: Parameters<typeof replaySession>[0] = {}) {
  const pair = replaySession(options);
  const [first, ...rest] = pages;
  const server = settingsServer(ownPage(first!, { name: "Page 1", pages: rest.map((docked, index) => page2(docked, `Page ${index + 2}`)) }));
  const page = await openWorkspace(server, { content: compareView(pair, createSpectateController(pair.a, pair.b)) });
  return { page, server };
}
const slider = () => screen.getByRole("slider", { name: "Replay position" });
const seek = (value: number) => fireEvent.change(slider(), { target: { value: String(value) } });

test("each page opens its own panels, and the last page returns after a reload", async () => {
  const { page } = await openCompare([[TELEMETRY], [CAR, DATA], []]);
  const view = () => document.querySelector("[data-spectate-view]")!.getAttribute("data-panel-collapsed");
  expect(page.columns()).toEqual([[TELEMETRY]]);
  expect(view()).toBe("false");
  await page.openPage("Page 2");
  expect(page.columns()).toEqual([[CAR], [DATA]]);
  expect(view()).toBe("true");
  await page.openPage("Page 3");
  expect(page.columns()).toEqual([]);
  await page.openPage("Page 2");
  const again = await page.reload();
  expect(again.activePage()).toBe("Page 2");
  expect(again.columns()).toEqual([[CAR], [DATA]]);
});

test("Telemetry shows one category at a time, opens on Inputs and leaves out what the game does not record", async () => {
  const { page } = await openCompare([[TELEMETRY]]);
  const panel = within(page.section(TELEMETRY)!);
  const tabs = () => within(panel.getByRole("tablist", { name: "Category" })).getAllByRole("tab");
  const selected = () => tabs().find((tab) => tab.getAttribute("aria-selected") === "true")!;
  const channels = () => Array.from(page.section(TELEMETRY)!.querySelectorAll("[data-channel-id]"), (row) => row.getAttribute("data-channel-id")!);
  expect(tabs().map((tab) => tab.textContent)).not.toContain("All");
  expect(selected().textContent).toBe("Inputs");
  const inputs = channels();
  expect(inputs.length).toBeGreaterThan(1);
  expect(inputs.filter((id) => id !== "comparison.time-delta" && !id.startsWith("inputs."))).toEqual([]);

  fireEvent.keyDown(selected(), { key: "End" });
  expect(selected()).toBe(tabs().at(-1)!);
  expect(document.activeElement).toBe(selected());
  expect(channels()).not.toEqual(inputs);
  fireEvent.keyDown(selected(), { key: "Home" });
  expect(channels()).toEqual(inputs);

  await page.user.click(panel.getByRole("tab", { name: "Fuel" }));
  expect(channels()).toContain("fuel.fuel");
  expect(channels()).not.toContain("fuel.ers-deploy-mode");
  expect(screen.queryByRole("group", { name: "ERS" })).toBeNull();
});

test("the chart range changes every chart but not the clock, and is remembered", async () => {
  const { page } = await openCompare([[TELEMETRY], [DATA]]);
  const range = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Range" });
  const axes = () => new Set(Array.from(document.querySelectorAll("[data-axis-start]"), (row) => `${row.getAttribute("data-axis-start")}..${row.getAttribute("data-axis-end")}`));
  const time = () => document.querySelector<HTMLElement>("[data-spectate-playback]")!.dataset.time;
  seek(4);
  expect(axes()).toEqual(new Set(["-10..10"]));
  await page.user.selectOptions(range(), "5");
  expect(axes()).toEqual(new Set(["-5..5"]));
  expect(time()).toBe("4");
  await page.openPage("Page 2");
  await page.openPage("Page 1");
  expect(range().value).toBe("5");
  await page.reload();
  expect(range().value).toBe("5");
  expect(axes()).toEqual(new Set(["-5..5"]));
});

test("Data shows one lap at a time, follows the clock and starts on lap A again when reopened", async () => {
  const { page } = await openCompare([[DATA], []]);
  const panel = () => within(page.section(DATA)!);
  const packet = () => Number(panel().getByTestId("packet").textContent);
  const speedA = panel().getByTestId("speed").textContent;
  expect(packet()).toBe(1000);
  await page.user.click(panel().getByRole("tab", { name: "B" }));
  expect(panel().getAllByRole("tabpanel")).toHaveLength(1);
  expect(packet()).toBe(2000);
  expect(panel().getByTestId("speed").textContent).not.toBe(speedA);
  seek(5);
  expect(packet()).toBeGreaterThan(2000);
  await page.openPage("Page 2");
  expect(page.section(DATA)).toBeNull();
  await page.openPage("Page 1");
  expect(panel().getByRole("tab", { name: "A" }).getAttribute("aria-selected")).toBe("true");
});

test("Car layout draws the four tires of both cars and explains compression as shock travel, not tire load", async () => {
  const travel = (index: number) => [0.02 + index / 10_000, 0.02, 0.03, 0.03];
  const { page } = await openCompare([[CAR]], { channels: { "suspension.suspension-travel-m": travel, "suspension.norm-suspension-travel": (index) => [0.5 + index / 1000, 0.4, 0.6, 0.6] } });
  const panel = within(page.section(CAR)!);
  expect(panel.getAllByRole("heading", { level: 3 }).map((heading) => heading.textContent)).toEqual(["A — Lap 1", "B — Lap 2"]);
  expect(panel.getAllByRole("img")).toHaveLength(8);
  await page.user.hover(page.section(CAR)!.querySelector("[data-slot='tooltip-trigger']")!);
  expect((await screen.findByRole("tooltip")).textContent).toContain("Share of current shock compression; this is not measured tire load.");
});

test("F1 names the battery mode each lap has at the cursor", async () => {
  await openCompare([[]], { gameId: "f1-2025", channels: { "fuel.ers-deploy-mode": (index) => (index < 60 ? 1 : 3), "motion.velocity-x": () => 50, "motion.velocity-z": () => 0 } });
  const modes = () => screen.getByRole("group", { name: "ERS" }).textContent;
  seek(1);
  const early = modes();
  expect(early).toMatch(/A.+B.+/);
  seek(9);
  expect(modes()).not.toBe(early);
});
