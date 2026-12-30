import { fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { analyseRoutes, openAnalyse } from "../support/analyse-page";
import { compareLap } from "../support/compare-page";
import { withLayoutWidth, withoutGraphics } from "../support/replay-lap";

const metrics = () => screen.findByRole("heading", { name: "Metrics at Cursor" });
const lapSelect = () => screen.getByRole<HTMLInputElement>("combobox", { name: "Search laps..." });
const position = () => screen.getByRole<HTMLInputElement>("slider", { name: "Replay position" });
const row = (label: string) => within(document.getElementById("replay-data-panel")!).getAllByText(label).map((element) => element.closest("tr, div")!.textContent).join(" ");
const sentTo = (calls: Awaited<ReturnType<typeof openAnalyse>>["calls"], path: string) => calls.filter((call) => call.method === "PATCH" && call.path === path).map((call) => call.body);

beforeEach(() => {
  localStorage.clear();
  withoutGraphics();
  withLayoutWidth(1600);
});
afterEach(() => mock.restore());

test("a lap opened from its session offers only that session's laps, and choosing one opens it at its start", async () => {
  const { user, address } = await openAnalyse();
  await metrics();
  expect(screen.queryByRole("combobox", { name: "Search tracks..." })).toBeNull();
  expect(screen.queryByRole("combobox", { name: "Search cars..." })).toBeNull();
  expect(lapSelect().value).toStartWith("Lap 7");
  fireEvent.change(position(), { target: { value: "1" } });
  expect(position().value).toBe("1");

  await user.click(lapSelect());
  expect(screen.getByRole("option", { selected: true }).textContent).toStartWith("Lap 7");
  await user.click(screen.getByRole("option", { name: /^Lap 8/ }));
  await waitFor(() => expect(address()).toBe("/acc/sessions/3/replay/8"));
  await waitFor(() => expect(lapSelect().value).toStartWith("Lap 8"));
  await metrics();
  expect(position().value).toBe("0");
});

test("a tune chosen for the lap and its notes are saved on that lap", async () => {
  const { user, calls } = await openAnalyse({ routes: {
    "GET /api/tunes": [{ id: 4, name: "Wet setup" }], "PATCH /api/laps/7/tune": { ok: true }, "PATCH /api/laps/7/notes": { ok: true },
  } });
  await metrics();
  await user.click(screen.getByRole("combobox", { name: "Setup:" }));
  await user.click(await screen.findByRole("option", { name: "Wet setup" }));
  await waitFor(() => expect(sentTo(calls, "/api/laps/7/tune")).toEqual([{ tuneId: 4 }]));

  await user.click(screen.getByRole("button", { name: "Add Notes" }));
  const dialog = within(await screen.findByRole("dialog"));
  await user.type(dialog.getByRole("textbox"), "Brake later");
  await user.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(sentTo(calls, "/api/laps/7/notes")).toEqual([{ notes: "Brake later" }]));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the guide explains the data panel and closes again", async () => {
  const { user } = await openAnalyse();
  await metrics();
  await user.click(screen.getByRole("button", { name: "Guide" }));
  const guide = await screen.findByRole("dialog", { name: "Data Panel Guide" });
  await user.click(within(guide).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Data Panel Guide" })).toBeNull());
});

test("the panel views switch beside the scene and Overview brings the data panel back", async () => {
  const { user } = await openAnalyse();
  await metrics();
  const views = within(screen.getByRole("group", { name: "Dock pages" }));
  await user.click(views.getByRole("button", { name: "Corner phases" }));
  await waitFor(() => expect(screen.queryByRole("heading", { name: "Metrics at Cursor" })).toBeNull());
  expect(views.getByRole("button", { name: "Corner phases" }).getAttribute("aria-pressed")).toBe("true");
  await user.click(views.getByRole("button", { name: "Overview" }));
  await metrics();
});

test("without an AI provider the chat leads to the AI settings", async () => {
  const { user } = await openAnalyse();
  await metrics();
  await user.click(screen.getByRole("button", { name: "AI chat" }));
  expect((await screen.findByRole("link", { name: "Set up AI" })).getAttribute("href")).toBe("/settings/ai");
});

test("the balance row explains the decision it shows, outside the panel that would cut it off", async () => {
  const { user } = await openAnalyse({ channels: () => ({ "motion.acceleration-x": 9, "motion.angular-velocity-y": 0.1, "tires.tire-slip-angle": [0.12, 0.12, 0.02, 0.02] }) });
  await metrics();
  const trigger = within(document.getElementById("replay-data-panel")!).getByRole("button", { name: /Balance: show explanation/ });
  const decision = trigger.parentElement!.textContent!.match(/(Understeer|Neutral|Oversteer)\s*\(([+-]?\d\.\d{2})\)/)!;
  expect(decision[1]).toBe("Understeer");
  await user.hover(trigger);
  const note = await screen.findByRole("tooltip");
  expect(note.textContent).toContain(`Decision — ${decision[1]} (${decision[2]})`);
  expect(document.getElementById("replay-data-panel")!.contains(note)).toBe(false);
});

test("the page says it is loading until the lap arrives", async () => {
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const laps = [compareLap(7), compareLap(8)];
  await openAnalyse({ laps, routes: { "GET /api/laps/7/replay-parts": async () => { await held; return analyseRoutes(laps)["GET /api/laps/7/replay-parts"]; } } });
  expect(await screen.findByText("Loading lap telemetry...")).toBeDefined();
  release();
  await metrics();
  expect(screen.queryByText("Loading lap telemetry...")).toBeNull();
});

test("a recording that cannot be read shows the reason instead of a replay", async () => {
  await openAnalyse({ routes: { "GET /api/laps/7/replay-parts": { parseError: "Unknown frame header" } } });
  expect((await screen.findByRole("alert")).textContent).toContain("Unknown frame header");
  expect(screen.queryByRole("heading", { name: "Metrics at Cursor" })).toBeNull();
});

const DRIVEN = (frame: number) => ({
  "motion.speed": 10 + frame, "engine.current-engine-rpm": 4000 + frame * 50, "inputs.gear": frame < 20 ? 2 : 5, "inputs.accel": frame * 6, "inputs.brake": 255 - frame * 6, "inputs.steer": frame * 3 - 60,
  "tires.tire-combined-slip": Array(4).fill(0.1 + frame / 50), "tires.tire-slip-angle": Array(4).fill(frame / 200), "tires.tire-slip-ratio": Array(4).fill(frame / 200), "tires.wheel-rotation-speed": Array(4).fill((10 + frame) / 0.33), "suspension.suspension-travel-m": Array(4).fill(0.01 + frame / 1000), "suspension.norm-suspension-travel": Array(4).fill(0.2 + frame / 100),
  "brakes.brake-bias": 0.567, "fuel.fuel": 0.8 - frame / 200, "fuel.ers-store-energy": 3_000_000 - frame * 10_000, "fuel.ers-deployed": 400_000, "fuel.ers-harvested": 200_000, "fuel.ers-deploy-mode": 2,
});
const COMMON_ROWS = ["Speed", "RPM", "Gear", "Throttle", "Brake", "Steer"];
const GAME_ROWS: [GameId, string[]][] = [["fm-2023", ["Grip Ask"]], ["f1-2025", ["Grip Ask", "Angle", "Travel"]], ["acc", ["Grip Ask", "Angle", "Travel"]], ["ac-evo", ["Grip Ask", "Angle", "Travel"]], ["iracing", ["Travel"]]];
test.each(GAME_ROWS)("%s: the data panel follows the cursor through the lap", async (gameId, rows) => {
  await openAnalyse({ gameId, channels: DRIVEN });
  await metrics();
  const labels = [...COMMON_ROWS, ...rows];
  const start = labels.map(row);
  fireEvent.change(position(), { target: { value: position().max } });
  await waitFor(() => expect(labels.map(row).filter((text, index) => text === start[index] || text.includes("—"))).toEqual([]));
});

test("ACC shows the brake bias, F1 its energy, mode and fuel at the cursor", async () => {
  const acc = await openAnalyse({ channels: DRIVEN });
  await metrics();
  expect(row("Brake Bias")).toContain("56.7%");
  acc.unmount();
  mock.restore();
  withoutGraphics();
  withLayoutWidth(1600);

  await openAnalyse({ gameId: "f1-2025", channels: DRIVEN });
  await metrics();
  fireEvent.change(position(), { target: { value: "1" } });
  await waitFor(() => expect(row("ERS Store")).toContain("70.0%"));
  expect(row("Deployed")).toContain("10.0%");
  expect(row("Harvested")).toContain("5.0%");
  expect(row("Mode")).toContain("HOTLAP");
  expect(row("Fuel")).toContain("10.0% used");
  expect(row("Fuel")).toContain("70.0% left");
});

const TEMPERATURES = { "tire.temperature.surface.representative": [81, 82, 83, 84], "tire.temperature.surface.inner": [81, 82, 83, 84], "tire.temperature.surface.middle": [81, 82, 83, 84], "tire.temperature.surface.outer": [81, 82, 83, 84], "tire.temperature.core": [91, 92, 93, 94], "tire.temperature.carcass.representative": [71, 72, 73, 74], "tire.temperature.carcass.left": [71, 72, 73, 74], "tire.temperature.carcass.middle": [71, 72, 73, 74], "tire.temperature.carcass.right": [71, 72, 73, 74] };
test.each(GAME_ROWS.map(([gameId]) => gameId))("%s: the car panel shows the temperature of each tire and has no 3D tab", async (gameId) => {
  await openAnalyse({ gameId, channels: () => TEMPERATURES });
  await metrics();
  const panel = within(document.getElementById("replay-car-panel")!);
  expect(panel.getByRole("img", { name: /^FL .*81°C/ })).toBeDefined();
  expect(panel.getByRole("img", { name: /^RR .*84°C/ })).toBeDefined();
  expect(screen.queryByRole("tab", { name: "3D" })).toBeNull();
});

const F1_SETUP = {
  frontWing: 23, rearWing: 17, onThrottle: 50, offThrottle: 55, frontCamber: -3, rearCamber: -1.5, frontToe: 0.05, rearToe: 0.2, frontSuspension: 30, rearSuspension: 12, frontAntiRollBar: 8, rearAntiRollBar: 5, frontRideHeight: 21, rearRideHeight: 45,
  brakePressure: 100, brakeBias: 54, engineBraking: 40, rearLeftTyrePressure: 21, rearRightTyrePressure: 21, frontLeftTyrePressure: 25, frontRightTyrePressure: 25, ballast: 6, fuelLoad: 10,
};
test("an F1 lap opens the car setup it was driven with", async () => {
  const { user } = await openAnalyse({ gameId: "f1-2025", routes: { "GET /api/laps/7/setup": { setup: F1_SETUP } } });
  await metrics();
  await user.click(await screen.findByRole("button", { name: "Car Setup" }));
  const setup = within(await screen.findByRole("dialog", { name: "Car Setup" }));
  expect(setup.getByText("Aerodynamics")).toBeDefined();
  expect(setup.getByText("23")).toBeDefined();
});

test("a second lap picked beside the lap opens Compare with both, and only laps of this track are offered", async () => {
  const laps = [compareLap(7), compareLap(8), compareLap(9, { trackId: "5" }), compareLap(10, { sessionId: 4, carId: "6" }), compareLap(11, { telemetryAvailable: false })];
  const { user, address } = await openAnalyse({ laps });
  await metrics();
  const picker = screen.getByRole<HTMLInputElement>("combobox", { name: "Pick one more lap to compare" });
  await waitFor(() => expect(picker.disabled).toBe(false));
  await user.click(picker);
  expect(screen.getAllByRole("option").map((option) => option.textContent!.match(/^Lap \d+/)?.[0])).toEqual(["Lap 8", "Lap 10"]);
  await user.click(screen.getByRole("option", { name: /^Lap 10/ }));
  await waitFor(() => expect(address()).toStartWith("/acc/compare"));
});
