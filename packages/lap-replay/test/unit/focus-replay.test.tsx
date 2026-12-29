import { answerRequests, screen, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { createSpectateController } from "../../ui/spectate-replay";
import type { SpectateSceneRequest } from "../../ui/spectate-scene-worker-protocol";
import { openCompare, openReplay, replayStage, replayTime, seekTo } from "../support/corner-replay";
import { lapMeta, recording, replaySession } from "../support/workspace-session";

beforeEach(() => { answerRequests({}); });
afterEach(() => {
  mock.restore();
  localStorage.clear();
});

const HOTLAP_THEN_MEDIUM = { "fuel.ers-deploy-mode": (frame: number) => (frame < 60 ? "2" : 1) };

async function openPair(gameId: GameId) {
  const stage = replayStage();
  const heading = { "motion.yaw": () => 0 };
  const pair = replaySession({ gameId, channels: gameId === "f1-2025" ? { ...HOTLAP_THEN_MEDIUM, ...heading } : heading });
  const controller = createSpectateController(pair.a, pair.b);
  controller.setActive(true);
  const page = openCompare(pair, controller);
  const scene = await stage.scene();
  /** The last message of a kind the page sent to the 3D scene. */
  const told = <Type extends SpectateSceneRequest["type"]>(type: Type) => scene.sent.filter((message): message is Extract<SpectateSceneRequest, { type: Type }> => message.type === type).at(-1);
  return { ...page, stage, told };
}
const toolbar = () => within(screen.getByRole("toolbar", { name: "Focus mode" }));
const focusButtons = () => toolbar().getAllByRole("button").map((button) => button.getAttribute("aria-label"));
const pressed = () => toolbar().getByRole("button", { pressed: true }).getAttribute("aria-label");
const mapColors = (side: "a" | "b") => [...new Set([...document.querySelectorAll(`[data-focus-lap="${side}"]`)].map((line) => line.getAttribute("stroke")))];

test("a focus mode colors both laps on the map and in the 3D scene and leaves the clock alone", async () => {
  const { user, told } = await openPair("f1-2025");
  seekTo(5);
  expect(focusButtons()).toEqual(["Inputs", "ERS mode", "Balance", "Speed"]);
  expect(toolbar().getByRole("switch", { name: "Pedal input walls" })).toBeDefined();
  const shown: Record<string, unknown> = {};
  for (const name of ["Speed", "ERS mode", "Balance", "Inputs"]) {
    await user.click(toolbar().getByRole("button", { name }));
    expect(pressed()).toBe(name);
    expect(mapColors("b")).toEqual(mapColors("a"));
    shown[name] = [told("focus")?.mode, mapColors("a")];
  }
  expect(shown).toEqual({
    Speed: ["speed", ["var(--telemetry-ers-mode-overtake)", "var(--telemetry-ers-mode-hotlap)"]],
    "ERS mode": ["ers", ["var(--telemetry-ers-mode-hotlap)", "var(--telemetry-ers-mode-medium)"]],
    Balance: ["balance", ["var(--app-text-muted)"]],
    Inputs: ["inputs", ["var(--ch-brake)", "var(--ch-throttle)"]],
  });
  expect(replayTime()).toBe(5);
});

test("a game without ERS offers no ERS mode, and a focus button names itself in a tooltip", async () => {
  const { user } = await openPair("fm-2023");
  expect(focusButtons()).toEqual(["Inputs", "Balance", "Speed"]);
  const speed = toolbar().getByRole("button", { name: "Speed" });
  await user.hover(speed);
  expect((await screen.findByRole("tooltip")).textContent).toBe("Speed");
  expect(speed.getAttribute("title")).toBeNull();
});

test("Enter on a segment of the map moves the replay to its start", async () => {
  const { user, stage } = await openPair("fm-2023");
  screen.getByRole("button", { name: /^T2 Ascari; / }).focus();
  await user.keyboard("{Enter}");
  stage.run(1.3);
  expect(Math.abs(replayTime() - 6)).toBeLessThan(0.1);
});

const ersRow = () => document.querySelector<HTMLElement>('[data-channel-id="fuel.ers-deploy-mode"]')!;
const ersModes = (side: "a" | "b") => [...ersRow().querySelectorAll(`[data-ers-side="${side}"]`)].map((band) => band.getAttribute("data-ers-mode"));

test("the fuel charts show the ERS mode of both laps as unbroken bands while the replay plays", async () => {
  const { user, stage } = await openPair("f1-2025");
  await user.click(screen.getByRole("button", { name: "Overview" }));
  await user.click(screen.getByRole("tab", { name: "Fuel" }));
  expect(within(ersRow()).getByRole("img", { name: "ERS; A HOTLAP, B HOTLAP" })).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Play replay" }));
  for (let step = 0; step < 4; step++) {
    stage.run(0.2);
    expect([ersModes("a"), ersModes("b")]).toEqual([["2", "1"], ["2", "1"]]);
  }
  expect(replayTime()).toBeGreaterThan(0.5);
});

test("a single replay shows one ERS lap", async () => {
  const stage = replayStage();
  const { user } = openReplay({ gameId: "f1-2025", lap: lapMeta(1), replay: recording({ simulator: "f1-2025", channels: HOTLAP_THEN_MEDIUM }) });
  await stage.scene();
  await user.click(screen.getByRole("tab", { name: "Fuel" }));
  expect(within(ersRow()).getByRole("img", { name: "ERS; HOTLAP" })).toBeDefined();
  expect(within(ersRow()).queryByText(/^[AB]\b/)).toBeNull();
  expect([ersModes("a"), ersModes("b")]).toEqual([["2", "1"], []]);
});

const batteryReplay = (channels: Record<string, (frame: number) => unknown>) =>
  ({ gameId: "ac-evo" as const, lap: lapMeta(1), replay: recording({ simulator: "ac-evo", channels }) });

test("a saved battery focus waits for a lap that recorded the charge", () => {
  localStorage.setItem("spectate-focus-mode", "battery");
  replayStage();
  const combustion = openReplay(batteryReplay({}));
  expect(focusButtons()).toEqual(["Inputs", "Balance", "Speed"]);
  expect(pressed()).toBe("Inputs");
  expect(localStorage.getItem("spectate-focus-mode")).toBe("battery");
  combustion.unmount();

  openReplay(batteryReplay({ "fuel.battery-charge-fraction": () => 0 }));
  expect(focusButtons()).toEqual(["Inputs", "Battery charge", "Balance", "Speed"]);
  expect(pressed()).toBe("Battery charge");
  expect(mapColors("a")).toEqual(["var(--telemetry-ers-mode-medium)"]);
});
