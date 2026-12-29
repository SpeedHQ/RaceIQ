import { screen, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { createSpectateController } from "../../ui/spectate-replay";
import { openWorkspace, ownPage, settingsServer } from "../support/workspace-dock";
import { compareView, replayView } from "../support/workspace-replay";
import { lapMeta, recording, replaySession } from "../support/workspace-session";

const pair = replaySession();

beforeEach(() => localStorage.clear());
afterEach(() => { mock.restore(); });

const openCompare = () => openWorkspace(settingsServer(ownPage([])), { content: compareView(pair, createSpectateController(pair.a, pair.b)) });
const openReplay = () => openWorkspace(settingsServer(ownPage([]), "replay-panel-width"), { content: replayView({ gameId: "fm-2023", lap: lapMeta(1), replay: recording() }) });

const toggle = (name: string) => screen.getByRole("switch", { name });
const isOn = (name: string) => toggle(name).getAttribute("aria-checked") === "true";
const overview = () => screen.queryByRole("region", { name: "Circuit overview" });
const CAR_MODES = ["Solid", "Hidden", "Wire"], TRAILS = ["Tire trails · Off", "Tire trails", "Full-lap tire trails"];
const button = (names: readonly string[]) => names.map((name) => screen.queryByRole("button", { name })).find((item) => item !== null)!;
const scene = () => ({
  overview: isOn("Circuit overview"), overviewShown: overview() !== null, tireInfo: isOn("Tire Info"),
  car: button(CAR_MODES).getAttribute("aria-label"), trails: button(TRAILS).getAttribute("aria-label"),
  line: document.querySelector("[data-racing-line-mode]")!.getAttribute("data-racing-line-mode"),
  focus: within(screen.getByRole("toolbar", { name: "Focus mode" })).getAllByRole("button", { pressed: true }).map((item) => item.getAttribute("aria-label")).filter((name) => name === "Speed" || name === "Inputs"),
});

test("the scene opens with its defaults and one lap has no position lock", async () => {
  await openReplay();
  expect(scene()).toMatchObject({ overview: true, overviewShown: true, tireInfo: false, car: "Solid", trails: "Tire trails · Off", line: "off", focus: ["Inputs"] });
  expect(isOn("Follow")).toBe(false);
  expect(screen.queryByRole("switch", { name: "Lock cars to same track position" })).toBeNull();
});

test("scene choices made in Replay return after a reload and carry over to Spectate and back", async () => {
  const replay = await openReplay();
  await replay.user.click(button(CAR_MODES));
  expect(button(CAR_MODES).getAttribute("aria-label")).toBe("Hidden");
  expect(button(CAR_MODES).getAttribute("aria-pressed")).toBe("false");
  await replay.user.click(button(CAR_MODES));
  for (const name of ["Circuit overview", "Follow", "Tire Info"]) await replay.user.click(toggle(name));
  await replay.user.click(button(TRAILS));
  await replay.user.click(document.querySelector("[data-racing-line-mode]")!);
  await replay.press("Speed");
  const chosen = { overview: false, overviewShown: false, tireInfo: true, car: "Wire", trails: "Tire trails", line: "track", focus: ["Speed"] };
  expect(scene()).toEqual(chosen);

  const again = await replay.reload();
  expect(scene()).toEqual(chosen);
  expect(isOn("Follow")).toBe(true);
  again.unmount();
  const compare = await openCompare();
  expect(scene()).toEqual(chosen);
  expect(isOn("Follow car A direction")).toBe(true);
  await compare.user.click(button(CAR_MODES));
  expect(button(CAR_MODES).getAttribute("aria-label")).toBe("Solid");
  compare.unmount();
  await openReplay();
  expect(scene()).toEqual({ ...chosen, car: "Solid" });
});

test("the position lock starts on and stays off once the driver turns it off", async () => {
  const locked = () => document.querySelector<HTMLElement>("[data-spectate-playback]")!.dataset.positionLock;
  const page = await openCompare();
  expect(isOn("Lock cars to same track position")).toBe(true);
  expect(locked()).toBe("true");
  await page.user.click(toggle("Lock cars to same track position"));
  expect(locked()).toBe("false");
  await page.reload();
  expect(isOn("Lock cars to same track position")).toBe(false);
  expect(locked()).toBe("false");
});

test("tire trails go from off to short to the whole lap and back", async () => {
  const page = await openReplay();
  const shown: (string | null)[] = [];
  for (let step = 0; step < 3; step++) {
    await page.user.click(button(TRAILS));
    shown.push(button(TRAILS).getAttribute("aria-label"));
  }
  expect(shown).toEqual(["Tire trails", "Full-lap tire trails", "Tire trails · Off"]);
});

test("F1 opens without its track scenery and keeps it on once the driver selects it", async () => {
  const scenery = () => screen.getByRole("switch", { name: "F1 25 track scene" }).getAttribute("aria-checked");
  const lap = recording({ simulator: "f1-2025" });
  const page = await openWorkspace(settingsServer(ownPage([]), "replay-panel-width"), { content: replayView({ gameId: "f1-2025", lap: lapMeta(1), replay: lap }) });
  expect(scenery()).toBe("false");
  await page.user.click(screen.getByRole("switch", { name: "F1 25 track scene" }));
  expect(scenery()).toBe("true");
  await page.reload();
  expect(scenery()).toBe("true");
});
