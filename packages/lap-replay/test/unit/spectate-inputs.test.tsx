import { act, answerRequests, renderWithQueries, screen, testQueryClient, within } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import type { ReplaySession, SpectateController, SpectateReading } from "@raceiq/lap-replay-contracts";
import type { GameId } from "@raceiq/shared/games/ids";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { SpectateInputs } from "../../ui/SpectateInputs";
import { replaySession } from "../support/workspace-session";

beforeEach(() => { answerRequests({}); });
afterEach(() => { mock.restore(); });

const reading = (values: Record<string, unknown>, distance = 300): SpectateReading => ({ time: 5, distance, pose: null, values }) as SpectateReading;

/** The readouts at one moment of the replay; `before` is where lap A was one second earlier. */
async function showInputs(pair: ReplaySession, { a = null, b = null, time = 5, before = 250 }: { a?: SpectateReading | null; b?: SpectateReading | null; time?: number; before?: number }) {
  const snapshot = { time, a, b };
  const controller = {
    subscribe: () => () => {}, getSnapshot: () => snapshot,
    sample: (at: number) => ({ a: at === time - 1 ? reading({}, before) : null, b: null }),
  } as unknown as SpectateController;
  const client = testQueryClient();
  client.setQueryData(queryKeys.settings, DEFAULT_DISPLAY_SETTINGS);
  renderWithQueries(<SpectateInputs pair={pair} controller={controller} />, client);
  // AMS2 looks for car models first.
  await act(async () => {});
}

/** Lap A loses one millisecond per metre and is level with lap B at 300 m. */
function comparison(gameId?: GameId): ReplaySession {
  const pair = replaySession({ gameId });
  return { ...pair, comparison: { ...pair.comparison, timeDelta: pair.comparison.traces!.distance.map((metres) => (metres - 300) / 1000) } };
}
const deltaText = () => screen.getByLabelText("Time delta · A − B").textContent;

test.each([
  ["gains", { a: 200, before: 250 }, "-0.100 s", "A gained 0.050 s on B over the last second", "0.05"],
  ["loses", { a: 400, before: 350 }, "+0.100 s", "A lost 0.050 s to B over the last second", "-0.05"],
  ["holds", { a: 300, before: 300 }, "0.000 s", "A is holding pace with B over the last second", "0"],
])("the time delta says when lap A %s", async (_, { a, before }, delta, trend, value) => {
  await showInputs(comparison(), { a: reading({}, a), b: reading({}), before });
  expect(deltaText()).toBe(delta);
  const meter = screen.getByRole("meter");
  expect(meter.getAttribute("aria-valuetext")).toBe(trend);
  expect(Number(meter.getAttribute("aria-valuenow"))).toBeCloseTo(Number(value), 6);
});

test("the first second has a time delta but no trend", async () => {
  await showInputs(comparison(), { a: reading({}, 400), b: reading({}), time: 0.5 });
  expect(deltaText()).toBe("+0.100 s");
  expect(screen.queryByRole("meter")).toBeNull();
  expect(screen.getByRole("img", { name: "One-second trend unavailable" })).toBeDefined();
});

test("a hole in lap A leaves the time delta and its trend empty", async () => {
  await showInputs(comparison(), { b: reading({}) });
  expect(deltaText()).toBe("—");
  expect(screen.getByRole("img", { name: "One-second trend unavailable" })).toBeDefined();
});

test("two laps show their own speed, steering, gear and pedals, and a dash where one has no value", async () => {
  await showInputs(comparison(), {
    a: reading({ "motion.speed": 10, "inputs.steer": 12, "inputs.gear": 3, "inputs.brake": 51, "inputs.accel": 0 }),
    b: reading({ "inputs.steer": -30, "inputs.gear": 4, "inputs.brake": 255 }),
  });
  const inputs = within(screen.getByRole("region", { name: "Driver input comparison" }));
  expect(inputs.getByRole("img", { name: /^Speed: A 36, B — / })).toBeDefined();
  expect(inputs.getByRole("img", { name: /^Steering input: A 12\.00.*, B -30\.00/ })).toBeDefined();
  expect(inputs.getByText("A 3")).toBeDefined();
  expect(inputs.getByText("B 4")).toBeDefined();
  for (const name of ["Lap A Brake: 20%", "Lap B Brake: 100%", "Lap A Throttle: 0%", "Lap B Throttle: —%"]) expect(inputs.getByLabelText(name)).toBeDefined();
});

test("one lap shows its values without a lap name or a time delta", async () => {
  await showInputs(replaySession({ single: true }), { a: reading({ "motion.speed": 10, "inputs.gear": 3, "inputs.brake": 51 }) });
  const inputs = within(screen.getByRole("region", { name: "Inputs" }));
  expect(inputs.getByRole("img", { name: "Speed" })).toBeDefined();
  expect(inputs.getByText("36")).toBeDefined();
  expect(inputs.getByText("3")).toBeDefined();
  expect(inputs.getByLabelText("Brake: 20%")).toBeDefined();
  expect(screen.queryByLabelText("Time delta · A − B")).toBeNull();
  expect(screen.queryByLabelText("B Balance")).toBeNull();
});

test.each([["fm-2023", "electronics.abs-active"], ["iracing", "brakes.brake-ab-sactive"]] as const)("%s lights ABS for the lap that uses it and leaves out aids no lap recorded", async (gameId, abs) => {
  await showInputs(replaySession({ gameId, channels: { [abs]: () => false } }), { a: reading({ [abs]: true }), b: reading({ [abs]: false }) });
  expect(screen.getByLabelText("A ABS").dataset.aidState).toBe("active");
  expect(screen.getByLabelText("B ABS").dataset.aidState).toBe("inactive");
  expect(screen.queryByLabelText("A TC")).toBeNull();
});

test("an aid that a lap recorded elsewhere is unavailable where the recording has a hole", async () => {
  await showInputs(replaySession({ single: true, channels: { "electronics.tc-active": () => true } }), {});
  expect(screen.getByLabelText("TC").dataset.aidState).toBe("unavailable");
});

test("AMS2 balance follows the slip angles", async () => {
  const cornering = (angles: (number | null)[]) => reading({ "motion.speed": 40, "motion.acceleration-x": 6, "motion.angular-velocity-y": 0.15, "tires.tire-slip-angle": angles });
  await showInputs(comparison("ams2"), { a: cornering([0.2, 0.2, 0.02, 0.02]), b: cornering([0.02, 0.02, 0.2, 0.2]) });
  expect(screen.getByLabelText("A Balance").textContent).toBe("Understeer");
  expect(screen.getByLabelText("B Balance").textContent).toBe("Oversteer");
});

test("AMS2 balance still reads when one wheel has no slip angle", async () => {
  await showInputs(replaySession({ gameId: "ams2", single: true }), {
    a: reading({ "motion.speed": 40, "motion.acceleration-x": 6, "motion.angular-velocity-y": 0.15, "tires.tire-slip-angle": [0.2, null, 0.02, 0.02] }),
  });
  expect(screen.getByLabelText("Balance", { selector: "output" }).textContent).not.toBe("—");
});
