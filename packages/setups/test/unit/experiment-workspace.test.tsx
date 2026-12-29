import { act, answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, beforeAll, expect, mock, test } from "bun:test";
import { getLocale, overwriteGetLocale } from "@raceiq/client-platform/runtime";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { LivePitData } from "@raceiq/shared/racing/live/types";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { Experiment, ExperimentGameId, ExperimentLapMetric, ExperimentVersion } from "../../contracts";
import { ExperimentWorkspace } from "../../ui/tunes/ExperimentWorkspace";
import { experiment, startFiles, version } from "../support/experiment-start";
import { failure, openPage } from "../support/setups-page";

beforeAll(() => initGameAdapters());
afterEach(() => {
  mock.restore();
  telemetryStore.actions.setSessionLaps([]);
  telemetryStore.actions.clearTelemetry();
});

const EXPERIMENT = "/api/experiments/5";
const BASE_PATH = "C:\\Setups\\Quali.carsetup";

const lap = (id: number, lapTime: number, extra: Partial<LapMeta> = {}): LapMeta => ({
  id, sessionId: 1, lapNumber: id, lapTime, isValid: true, classification: "pace", createdAt: `2026-01-01T00:0${id}:00Z`, carId: "f1", trackId: "indy", experimentId: 5, experimentVersionId: 31, processing: { state: "ready", stage: null, error: null }, ...extra,
});

type Saved = { gameId?: ExperimentGameId; session?: Partial<Experiment>; versions?: ExperimentVersion[]; laps?: LapMeta[]; metrics?: ExperimentLapMetric[] };

/** Opens the workspace of experiment 5 as the server has it. `routes` adds or replaces answers. */
async function openWorkspace({ gameId = "ac-evo", session = {}, versions = [version()], laps = [], metrics = [] }: Saved = {}, routes: Parameters<typeof answerRequests>[0] = {}) {
  const calls = answerRequests({
    [`GET ${EXPERIMENT}`]: () => experiment({ gameId, ...session }),
    [`GET ${EXPERIMENT}/versions`]: () => versions,
    [`GET ${EXPERIMENT}/lap-metrics`]: () => metrics,
    [`GET ${EXPERIMENT}/setup-candidates`]: () => ({ candidates: [] }),
    [`GET ${EXPERIMENT}/chat`]: () => ({ messages: [] }),
    "GET /api/experiments/run": () => ({ run: null }),
    "GET /api/chats/tune-session-5/generations": () => ({ activeThreadId: "tune-session-5", generations: [] }),
    "GET /api/tunes/setup-files": () => startFiles,
    "GET /api/laps": () => laps,
    "GET /api/acc/cars": () => [{ model: "bmw_m4_gt3", name: "BMW M4 GT3" }],
    ...routes,
  });
  const page = await openPage(() => <ExperimentWorkspace TrackPanel={() => null} gameId={gameId} experimentId={5} />);
  return { ...page, calls, sent: (path: string) => calls.filter((call) => call.method === "POST" && call.path === path).map(({ body }) => body) };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
/** The values shown next to a label, for example "Laps3". */
const figures = (label: string) => screen.getAllByText(label).map((element) => element.parentElement!.textContent);

test("the workspace says while the experiment loads and when it cannot, and leads back to the list", async () => {
  const loading = Promise.withResolvers<Response>();
  const { user, at } = await openWorkspace({}, { [`GET ${EXPERIMENT}`]: () => loading.promise });
  expect(await screen.findByText("Loading experiment…")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  loading.resolve(failure(500, "down"));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not load experiment. Try again.");
  await user.click(screen.getByRole("button", { name: /Experiments/ }));
  await waitFor(() => expect(at()).toMatch(/\/experiments$/));
});

test("the way back to the list follows the chosen language", async () => {
  const locale = getLocale();
  overwriteGetLocale(() => "de");
  try {
    await openWorkspace({}, { [`GET ${EXPERIMENT}`]: () => failure(500, "down") });
    expect(await screen.findByRole("button", { name: "Experimente" })).toBeDefined();
  } finally {
    overwriteGetLocale(() => locale);
  }
});

test("an experiment that no longer exists is named as missing", async () => {
  await openWorkspace({}, { [`GET ${EXPERIMENT}`]: () => Response.json(null) });
  expect((await screen.findByText("Experiment not found.")).getAttribute("role")).toBeNull();
});

test("the overview counts only this experiment's driven laps", async () => {
  await openWorkspace({
    gameId: "acc",
    session: { carName: "bmw_m4_gt3", trackName: "brands_hatch", headVersionId: 32 },
    versions: [version(), version({ id: 32, version: 2, label: "v2", parentVersionId: 31 })],
    laps: [
      lap(1, 90.5), lap(2, 89.25, { experimentVersionId: 32 }), lap(3, 120, { isValid: false, experimentVersionId: 32 }),
      lap(4, 80, { classification: "out_lap" }), lap(5, 70, { experimentId: 9 }),
    ],
    metrics: [{ lapId: 1, fuelPerLap: 2.5 }, { lapId: 2, fuelPerLap: 3 }, { lapId: 3 }],
  });
  expect(await screen.findByText("BMW M4 GT3 · Brands Hatch")).toBeDefined();
  await waitFor(() => expect(figures("Fuel/lap")).toContain("Fuel/lap2.75 L"));
  expect(figures("Laps")).toContain("Laps3");
  expect(figures("Best lap")).toContain("Best lap1:29.250");
  expect(figures("Best setup")).toContain("Best setupv2 · 1:29.250");
  expect(figures("Avg (valid) lap")).toContain("Avg (valid) lap1:29.875");
  expect(figures("Drive time")).toContain("Drive time5m");
});

test("the overview has no figures before the first lap, and a lost version history is reported", async () => {
  await openWorkspace({ session: { baseSetupPath: BASE_PATH } }, { [`GET ${EXPERIMENT}/versions`]: () => failure(500, "down") });
  expect(await screen.findByText("Could not load version history.")).toBeDefined();
  expect(figures("Laps")).toContain("Laps0");
  for (const label of ["Best lap", "Best setup", "Avg (valid) lap", "Drive time", "Fuel/lap"]) expect(figures(label)).toContain(`${label}—`);
});

test("the live dashboard counts the stint, and its laps open in the review", async () => {
  const { user, router } = await openWorkspace();
  await user.click(await screen.findByRole("button", { name: "Dashboard" }));
  expect(await screen.findByText("No live laps yet — run 3 clean laps this run for a reliable recommendation.")).toBeDefined();
  expect(screen.queryByText("Race engineer")).toBeNull();
  act(() => {
    telemetryStore.actions.setSessionLaps([lap(1, 91), lap(2, 90)]);
    telemetryStore.actions.setPit({ fuelPerLap: 2.4 } as LivePitData);
  });
  expect(await screen.findByText("2 / 3 laps this run")).toBeDefined();
  expect(figures("Best")).toContain("Best1:30.000");
  expect(figures("Avg")).toContain("Avg1:30.500");
  expect(figures("Fuel/lap")).toContain("Fuel/lap2.40 L");
  act(() => telemetryStore.actions.setSessionLaps([lap(1, 91), lap(2, 90), lap(3, 92)]));
  expect(await screen.findByText("3 laps")).toBeDefined();
  await user.click(button("Review laps"));
  await waitFor(() => expect(router.state.location.pathname).toMatch(/\/experiments\/5\/review$/));
  expect(router.state.location.search).toEqual({ laps: "1,2,3" } as never);
});

test("closing the live dashboard returns to the overview and the engineer", async () => {
  const { user } = await openWorkspace({ session: { focus: "driver" } });
  await user.click(await screen.findByRole("button", { name: "Dashboard" }));
  await screen.findByText("Current stint");
  await user.click(button("Close"));
  expect(await screen.findByText("Driver coach")).toBeDefined();
  expect(figures("Laps")).toContain("Laps0");
  expect(screen.queryByText("Current stint")).toBeNull();
});

test("an experiment that lost its first version gets it back from its setup file", async () => {
  const versions: ExperimentVersion[] = [];
  const { sent } = await openWorkspace({ session: { baseSetupPath: BASE_PATH }, versions }, {
    [`POST ${EXPERIMENT}/bases`]: () => { versions.push(version()); return version(); },
  });
  await waitFor(() => expect(sent(`${EXPERIMENT}/bases`)).toEqual([{ setupPath: BASE_PATH, label: "v1", setHead: true }]));
  expect(screen.queryByText("Add your base setup")).toBeNull();
});

test("a setup experiment without a base starts with the setup checklist", async () => {
  const { sent } = await openWorkspace({ versions: [] });
  expect(await screen.findByText("Add your base setup")).toBeDefined();
  expect(screen.queryByText("Best setup")).toBeNull();
  expect(sent(`${EXPERIMENT}/bases`)).toEqual([]);
});

test("a driver experiment without a base keeps its overview, and the coach offers to add a setup", async () => {
  const { user } = await openWorkspace({ session: { focus: "driver" }, versions: [] });
  expect(await screen.findByText("Tell me what the car is doing. I can suggest changes once you add a setup.")).toBeDefined();
  expect(screen.queryByText("Add your base setup")).toBeNull();
  expect(figures("Laps")).toContain("Laps0");
  await user.click(button("Add setup"));
  expect(await screen.findByRole("dialog")).toBeDefined();
});

test("F1 experiments capture the setup from the game and say why they could not", async () => {
  const { user, sent } = await openWorkspace({ gameId: "f1-2025", versions: [] }, { [`POST ${EXPERIMENT}/capture-setup`]: () => failure(409, "No setup seen yet") });
  await user.click(await screen.findByRole("button", { name: "Capture setup" }));
  expect((await screen.findByText("No setup seen yet")).getAttribute("role")).toBe("alert");
  expect(sent(`${EXPERIMENT}/capture-setup`)).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Add base" })).toBeNull();
  expect(screen.queryByText("Tell me what the car is doing. I can suggest changes once you add a setup.")).toBeNull();
});
