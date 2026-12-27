import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";

import { runtime } from "@raceiq/e2e-support/config/runtime";

import { HOST_STOPPED, getActiveLayout, overlaySettings } from "./support/overlay-settings";

/** Experiment widget on the desktop overlay canvas (docs/plans/ac-evo-experiments-contract.md E14, without the native click area). */

const MONITORS = [{ id: "m1", primary: true, x: 0, y: 0, width: 1280, height: 720 }];
const CANVAS = `/overlay?monitors=${encodeURIComponent(JSON.stringify(MONITORS))}`;
const LAYOUT = {
  version: 1,
  unit: "metric",
  placements: [{ id: "e2e-experiment", widget: "experiment", enabled: true, monitor: null, x: 40, y: 40, width: 420, height: 210, opacity: 1 }],
};
const settings = overlaySettings(runtime.seeded.dataDir);
const RUN = {
  id: 7,
  revision: 3,
  experimentId: 2,
  experimentName: "M4 GT3 @ Brands Hatch Indy",
  gameId: "ac-evo",
  version: { id: 31, label: "v2", kind: "setup", setupFileName: "race_v2.carsetup", bestLapSec: null },
  comparedVersion: null,
  state: "waiting-setup",
  pauseReason: null,
  endReason: null,
  targetLaps: 5,
  cleanLaps: 0,
  unassignedLapIds: [],
  lastLap: null,
  changes: [{ label: "Front anti-roll bar", from: "3", to: "2" }],
  verdict: null,
  verdictDeltaSec: null,
  startedAt: "2026-12-23T10:00:00.000Z",
  endedAt: null,
};

async function openCanvas(page: Page, run: Record<string, unknown> | null) {
  const state = { run, posts: [] as string[], failing: false, socket: undefined as WebSocketRoute | undefined };
  await page.routeWebSocket(/\/ws(\?.*)?$/, (socket) => { state.socket = socket; });
  await page.route("**/api/overlays/host", (route) => route.fulfill({ json: { state: "running", editing: false, monitors: MONITORS, hideHotkey: "Alt+1", hideHotkeyRegistered: true } }));
  await page.route("**/api/overlays/displayed-layout", (route) => route.fulfill({ json: { gameId: "ac-evo", selection: "e2e-experiment", layout: LAYOUT } }));
  await page.route("**/api/experiments/run", (route) => route.fulfill({ json: { run: state.run } }));
  await page.route("**/api/experiments/runs/**", (route) => {
    const action = route.request().url().split("/").at(-1) ?? "";
    state.posts.push(action);
    if (state.failing) return route.abort();
    const next = action === "end"
      ? { ...state.run, state: "ended", endReason: "driver", endedAt: new Date().toISOString() }
      : { ...state.run, state: "recording", pauseReason: null };
    state.run = { ...next, revision: Number(state.run?.revision) + 1 };
    return route.fulfill({ json: { run: state.run } });
  });
  await page.goto(CANVAS, { waitUntil: "domcontentloaded" });
  return state;
}

const widget = (page: Page) => page.getByRole("region", { name: "Experiment" });

test.describe("experiment overlay widget", () => {
  test("confirms the setup, keeps going, then ends the run", async ({ page }) => {
    const state = await openCanvas(page, RUN);
    await expect(widget(page)).toContainText("Waiting · v2", { timeout: 30_000 });
    await expect(widget(page)).toContainText("Front anti-roll bar 3 → 2");
    await expect(widget(page)).toContainText("File: race_v2.carsetup");

    await widget(page).getByRole("button", { name: "I've loaded it" }).click();
    await expect(widget(page)).toContainText("0 / 5 laps");

    await widget(page).getByRole("button", { name: "End run" }).click();
    await expect(widget(page)).toContainText("End this run?");
    await widget(page).getByRole("button", { name: "Keep going" }).click();
    await expect(widget(page)).toContainText("Recording · v2");
    expect(state.posts).toEqual(["confirm-setup"]);

    await widget(page).getByRole("button", { name: "End run" }).click();
    await widget(page).getByRole("button", { name: "End run" }).click();
    await expect(widget(page)).toContainText("Not enough laps");
    await expect(widget(page).getByRole("button")).toHaveCount(0);
    expect(state.posts).toEqual(["confirm-setup", "end"]);
  });

  test("a failed resume keeps the paused run and says why", async ({ page }) => {
    const state = await openCanvas(page, { ...RUN, state: "paused", pauseReason: "restarted" });
    state.failing = true;
    const resume = widget(page).getByRole("button", { name: "Resume" });
    await resume.click({ timeout: 30_000 });
    await expect(widget(page).getByRole("alert")).toHaveText("That didn't work. Try again.");
    await expect(widget(page)).toContainText("RaceIQ restarted");
    await expect(resume).toBeEnabled();
  });

  test("ignores an older revision sent over the socket", async ({ page }) => {
    const state = await openCanvas(page, { ...RUN, state: "recording", cleanLaps: 2, revision: 5 });
    await expect(widget(page)).toContainText("2 / 5 laps", { timeout: 30_000 });
    const send = (revision: number, cleanLaps: number) => state.socket?.send(JSON.stringify({ type: "experiment-run-updated", run: { ...state.run, revision, cleanLaps } }));
    send(4, 1);
    send(6, 3);
    await expect(widget(page)).toContainText("3 / 5 laps");
    send(5, 1);
    await expect(widget(page)).toContainText("3 / 5 laps");
  });

  test("stays hidden without an open run", async ({ page }) => {
    const loaded = page.waitForResponse("**/api/experiments/run");
    await openCanvas(page, null);
    await loaded;
    await expect(widget(page)).toHaveCount(0);
  });
});

test.describe("experiment widget offer", () => {
  let previous: ReturnType<typeof settings.read>;
  test.beforeEach(() => {
    previous = settings.read();
    settings.write({});
  });
  test.afterEach(() => settings.write(previous));

  test("adds the widget to a copy of the starter layout used for Assetto Corsa Evo", async ({ page, request }) => {
    const starter = await getActiveLayout(request, "ac-evo");
    await page.route("**/api/overlays/host", (route) => route.fulfill({ json: HOST_STOPPED }));
    await page.route("**/api/experiments/run", (route) => route.fulfill({ json: { run: RUN } }));
    await page.goto("/overlays/game", { waitUntil: "domcontentloaded" });
    const offer = page.getByRole("complementary", { name: "See your run in game" });
    await offer.getByRole("button", { name: "Add", exact: true }).click({ timeout: 30_000 });
    await expect(offer).toHaveCount(0);

    const active = await getActiveLayout(request, "ac-evo");
    expect(active.selection).not.toBe(starter.selection);
    expect(active.layout.placements.map((placement) => placement.widget)).toEqual([...starter.layout.placements.map((placement) => placement.widget), "experiment"]);
  });
});
