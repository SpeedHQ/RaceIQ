import { act } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { PlainWorkspace, openWorkspace, ownPage, settingsServer } from "../support/workspace-dock";
import { replayDock } from "../support/workspace-session";

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

const segments = [
  { name: "Turn 1", type: "corner", startFrac: 0, endFrac: 0.25 },
  { name: "Back straight", type: "straight", startFrac: 0.25, endFrac: 1 },
];

async function openWidget(id: string) {
  const dock = { ...replayDock(), segments };
  await openWorkspace(settingsServer(ownPage([id])), { content: <PlainWorkspace dock={dock} /> });
  const read = (selector: string) => Array.from(document.getElementById(id)!.querySelectorAll(selector), (element) => element.textContent);
  return { read, scrub: (time: number) => act(() => dock.controller.scrub(time)) };
}

test("a section widget shows the reading now and the section so far, both following the cursor", async () => {
  const { read, scrub } = await openWidget("spectate-analytics-grip");
  scrub(0.5);
  const now = read('[data-analytics-live] [data-analytics-value="a"]'), soFar = read('[data-analytics-row] [data-analytics-value="a"]');
  expect(now.some((value) => /\d/.test(value!))).toBe(true);
  expect(soFar.some((value) => /\d/.test(value!))).toBe(true);
  scrub(1.6);
  expect(read('[data-analytics-live] [data-analytics-value="a"]')).not.toEqual(now);
  expect(read('[data-analytics-row] [data-analytics-value="a"]')).not.toEqual(soFar);
});

test("a segment plot holds one segment's points while the cursor is inside it", async () => {
  const { scrub } = await openWidget("spectate-segment-gg");
  const points = () => Number(document.querySelector("[data-segment-points]")!.getAttribute("data-segment-points"));
  scrub(0.5);
  const first = points();
  expect(first).toBeGreaterThan(0);
  scrub(2);
  expect(points()).toBe(first);
  scrub(6);
  expect(points()).toBeGreaterThan(first);
});

test("a live widget reads the car at the cursor", async () => {
  const { read, scrub } = await openWidget("spectate-live-inputs");
  scrub(0.5);
  const throttle = () => read('[data-live-meter="Throttle"] [data-live-value="a"]')[0];
  expect(throttle()).toBe("0%");
  scrub(2);
  expect(throttle()).toBe("47%");
});
