import { fireEvent, screen, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import type { SpectateController } from "@raceiq/lap-replay-contracts";
import { openWorkspace, ownPage, settingsServer, withoutRenderer } from "../support/workspace-dock";
import { createSpectateController } from "../../ui/spectate-replay";
import { compareView, replayView } from "../support/workspace-replay";
import { lapMeta, recording, replaySession } from "../support/workspace-session";

const REPLAY = "replay-panel-width";
const LAST = 12;
const slider = () => screen.getByRole<HTMLInputElement>("slider", { name: "Replay position" });
const clock = () => document.querySelector<HTMLElement>("[data-spectate-playback]")!;
const time = () => Number(clock().dataset.time);
const key = (name: string, target: Element = document.body) => fireEvent.keyDown(target, { key: name });

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

async function openReplay(docked: readonly string[], options: Parameters<typeof recording>[0] = {}, width?: number) {
  let controller: SpectateController | null = null;
  const insight = { id: "lockup", category: "driving", severity: "warning", label: "Front lockup", detail: "FL locked", frameIndices: [30, 70], occurrencePackets: [30, 70] };
  const replay = { ...recording(options), insights: [insight] } as unknown as ReturnType<typeof recording>;
  const view = (lapId: number) => replayView({ gameId: options.simulator ?? "fm-2023", lap: lapMeta(lapId), replay: lapId === 1 ? replay : recording({ lapId }), onController: (next) => { controller = next; } });
  const page = await openWorkspace(settingsServer(ownPage(docked), REPLAY), { width, content: view(1) });
  return { page, view, controller: () => controller!, seek: (value: number) => fireEvent.change(slider(), { target: { value: String(value) } }) };
}

test("arrow keys step one recorded frame and stop at both ends of the lap", async () => {
  const { seek } = await openReplay([]);
  key("ArrowRight");
  expect(time()).toBeCloseTo(0.1, 6);
  expect(clock().dataset.playing).toBe("false");
  key("ArrowLeft");
  expect(time()).toBe(0);
  key("ArrowLeft");
  expect(time()).toBe(0);
  seek(5.05);
  key("ArrowRight");
  expect(time()).toBeCloseTo(5.1, 6);
  seek(LAST);
  key("ArrowRight");
  expect(time()).toBeCloseTo(LAST, 6);
  key("ArrowLeft");
  expect(time()).toBeCloseTo(LAST - 0.1, 6);
});

test("arrow keys in the slider and in a text field are left to that control", async () => {
  const { seek } = await openReplay([]);
  seek(3);
  expect(slider().step).toBe("0.001");
  expect(key("ArrowRight", slider())).toBe(true);
  for (const tag of ["input", "textarea"]) {
    const field = document.body.appendChild(document.createElement(tag));
    expect(key("ArrowRight", field)).toBe(true);
    field.remove();
  }
  expect(time()).toBe(3);
});

test("the clock plays, pauses and changes speed, and a second lap starts from zero", async () => {
  const { page, view, controller, seek } = await openReplay([]);
  await page.press("Play replay");
  expect(clock().dataset.playing).toBe("true");
  await page.press("Pause replay");
  expect(clock().dataset.playing).toBe("false");
  await page.user.selectOptions(screen.getByRole("combobox", { name: "Playback speed" }), "2");
  expect(controller().getSnapshot().speed).toBe(2);
  seek(4);
  await page.press("AI chat");
  expect(screen.getByText("Lap chat")).toBeDefined();
  expect(time()).toBe(4);
  expect(screen.queryByRole("switch", { name: "Lock cars to same track position" })).toBeNull();

  withoutRenderer(() => page.rerender(view(2)));
  await page.flush();
  expect(time()).toBe(0);
  expect(clock().dataset.playing).toBe("false");
});

for (const [name, omit] of [["with", []], ["without", ["timing.distance-traveled"]]] as const) {
  test(`segment times add up to the lap ${name} a recorded distance; the cursor only moves the highlight`, async () => {
    const { page, seek } = await openReplay(["replay-segments-panel"], { omit });
    const panel = page.section("replay-segments-panel")!;
    const times = () => within(panel).getAllByText(/^\d+\.\d{3} s$/).map((element) => element.textContent!);
    const current = () => Array.from(panel.querySelectorAll('[aria-current="true"]'), (element) => element.textContent);
    const first = times();
    expect(first).toHaveLength(4);
    expect(first.reduce((sum, value) => sum + Number.parseFloat(value), 0)).toBeCloseTo(LAST, 1);
    expect(current()).toEqual([expect.stringContaining("Turn 1")]);
    seek(LAST - 1);
    expect(current()).toEqual([expect.stringContaining("Main straight")]);
    expect(times()).toEqual(first);
  });
}

test("an insight moves the replay to its frame, and the next event moves it on", async () => {
  const { page } = await openReplay(["replay-insights-panel"]);
  spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  await page.user.click(screen.getByText("Front lockup"));
  expect(time()).toBeCloseTo(3, 6);
  await page.press("Next Front lockup event");
  expect(time()).toBeCloseTo(7, 6);
});

test("Telemetry and the pedals show one lap without A or B, and the four wheels share one chart", async () => {
  const { page } = await openReplay(["replay-telemetry-panel"]);
  const panel = within(page.section("replay-telemetry-panel")!);
  expect(panel.getAllByRole("img").map((chart) => chart.getAttribute("aria-label")).filter((label) => /; A /.test(label!))).toEqual([]);
  const pedal = (channel: string) => Array.from(document.querySelectorAll<HTMLElement>(`[data-pedal="${channel}"] i`), (bar) => bar.style.background);
  expect([pedal("inputs.brake"), pedal("inputs.accel")]).toEqual([["var(--ch-brake)"], ["var(--ch-throttle)"]]);
  await page.user.click(panel.getByRole("tab", { name: "Tires" }));
  const label = panel.getAllByRole("img").map((chart) => chart.getAttribute("aria-label")!).find((text) => /FL .*FR .*RL .*RR /.test(text));
  expect(label).toBeDefined();
});

for (const gameId of ["fm-2023", "f1-2025"] as const) {
  test(`${gameId} replay keeps its controls and panels on a phone`, async () => {
    const { page } = await openReplay(["replay-data-panel", "replay-telemetry-panel"], { simulator: gameId, channels: { "motion.velocity-x": () => 50, "motion.velocity-z": () => 0 } }, 390);
    expect(page.titleBars()).toEqual(["replay-data-panel", "replay-telemetry-panel"]);
    expect(page.toggles()).toEqual(["replay-ai-panel"]);
    expect(screen.getByText("Steering input")).toBeDefined();
    const overview = () => screen.queryByRole("region", { name: "Circuit overview" });
    await page.press("Close Circuit overview");
    expect(overview()).toBeNull();
    await page.user.click(screen.getByRole("switch", { name: "Circuit overview" }));
    spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
    fireEvent.keyDown(within(overview()!).getByRole("button", { name: /Back straight/ }), { key: "Enter" });
    expect(Number(clock().dataset.aDistance)).toBeCloseTo(150, 0);
  });
}

test("one lap and two laps open on the same panels", async () => {
  const titles = () => Array.from(document.querySelectorAll("[data-panel-titlebar]"), (bar) => bar.textContent);
  const single = await openWorkspace(settingsServer(undefined, REPLAY), { content: replayView({ gameId: "fm-2023", lap: lapMeta(1), replay: recording() }) });
  await single.openPage("Overview");
  const replay = titles();
  single.unmount();
  const pair = replaySession();
  const compare = await openWorkspace(settingsServer(), { content: compareView(pair, createSpectateController(pair.a, pair.b)) });
  await compare.openPage("Overview");
  expect(replay.length).toBeGreaterThan(2);
  expect(titles().toSorted()).toEqual(replay.toSorted());
});

test("one lap opens on two columns, with segment times and findings on pages of their own", async () => {
  const content = replayView({ gameId: "fm-2023", lap: lapMeta(1), replay: recording(), onController: () => {} });
  const page = await openWorkspace(settingsServer(undefined, REPLAY), { width: 1280, content });
  expect(page.columns()).toEqual([["replay-telemetry-panel", "replay-car-panel"], ["replay-data-panel"]]);
  expect(page.pageNames()).not.toContain("Car now");
  await page.openPage("Corner phases");
  const sectionTime = document.querySelector("[data-dock-scope]")!.textContent!.match(/\d+\.\d{3} s$/)![0];
  await page.openPage("Timings");
  expect(document.querySelector("#replay-segments-panel [aria-current]")!.textContent).toEndWith(sectionTime);
  expect(page.columns()).toEqual([["replay-segments-panel"]]);
  await page.openPage("Time loss");
  expect(page.columns()).toEqual([["replay-time-loss-panel"]]);
  await page.openPage("Insights");
  expect(page.columns()).toEqual([["replay-insights-panel"]]);
});
