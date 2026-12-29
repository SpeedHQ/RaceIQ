import { answerRequests, fireEvent, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { getLocale, overwriteGetLocale } from "@raceiq/client-platform/runtime";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { controlLabels } from "@raceiq/test-dom";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { ExperimentReviewDashboard } from "../../ui/ExperimentReviewDashboard";
import { SessionTimeLossRoute } from "../../ui/session-routes";
import { PairTimeLoss } from "../../ui/time-loss/PairTimeLoss";
import { lapMeta, openReview } from "../support/review-page";
import { alignedAnswer, LAPS, readLoss, timeLossRoutes } from "../support/time-loss";

const locale = getLocale;
afterEach(() => {
  mock.restore();
  overwriteGetLocale(locale);
});

const LOSS_OF_102 = { corners: ["T1+0.10", "T2+0.60", "T3+0.30"], gap: "+1.00" };
const NEEDS_LAP = "Time loss needs a second valid lap in this session.";

function openView(laps: LapMeta[] = LAPS, extra: Record<string, object> = {}) {
  const calls = answerRequests(timeLossRoutes(laps, extra));
  return openReview("/acc/sessions/7/analyse/time-loss", { "time-loss": SessionTimeLossRoute }).then((page) => ({ ...page, calls }));
}

const pairCorners = async () => (await screen.findAllByTestId("corner-loss-row")).map((row) => row.textContent);

const renderInGame = (ui: React.ReactElement) =>
  renderWithQueries(<ControlLabelsProvider labels={controlLabels}><GameRouteProvider value="acc">{ui}</GameRouteProvider></ControlLabelsProvider>);

test("the session view opens on the lap behind the best one, and Compare shows the same loss or its opposite", async () => {
  const { unmount } = await openView();
  expect(await readLoss("time-loss-view")).toEqual(LOSS_OF_102);
  expect(screen.getByRole<HTMLInputElement>("combobox", { name: "Reference lap" }).value).toBe("Lap 1 · 1:31.000");
  unmount();

  const compare = renderInGame(<PairTimeLoss gameId="acc" lap={LAPS[1]!} reference={LAPS[0]!} />);
  expect(await pairCorners()).toEqual(LOSS_OF_102.corners);
  compare.unmount();

  renderInGame(<PairTimeLoss gameId="acc" lap={LAPS[0]!} reference={LAPS[1]!} />);
  expect(await pairCorners()).toEqual(["T1-0.10", "T2-0.60", "T3-0.30"]);
});

test("Compare selects a corner from the strip, the map and the traces", async () => {
  answerRequests(timeLossRoutes());
  const { user } = renderInGame(<PairTimeLoss gameId="acc" lap={LAPS[1]!} reference={LAPS[0]!} />);
  await pairCorners();
  const strip = within(screen.getByRole("region", { name: "Corners" }));
  const state = () => ({
    current: strip.getAllByRole("button").filter((button) => button.getAttribute("aria-current") === "true").map((button) => button.textContent),
    card: within(screen.getByTestId("corner-card")).getByRole("heading").textContent,
    zoomed: screen.queryByRole("button", { name: "Next corner" }) != null,
  });
  expect(state()).toEqual({ current: ["T2+0.60"], card: "T2", zoomed: false });

  strip.getByRole("button", { name: /T3/ }).focus();
  await user.keyboard("{Enter}");
  expect(state()).toEqual({ current: ["T3+0.30"], card: "T3", zoomed: true });
  await user.keyboard("{Enter}");
  expect(state()).toEqual({ current: ["T2+0.60"], card: "T2", zoomed: false });

  fireEvent.click(within(screen.getByTestId("time-loss-map")).getByText("T1"));
  expect(state()).toEqual({ current: ["T1+0.10"], card: "T1", zoomed: true });
  await user.click(strip.getByRole("button", { name: /T1/ }));

  const charts = screen.getByTestId("time-loss-charts");
  charts.getBoundingClientRect = () => new DOMRect(0, 0, 700, 262);
  await user.pointer({ keys: "[MouseLeft]", target: charts, coords: { clientX: 600, clientY: 50 } });
  expect(state()).toEqual({ current: ["T3+0.30"], card: "T3", zoomed: true });
});

test("Compare without corner data keeps the map and traces and shows no corner card", async () => {
  answerRequests(timeLossRoutes(LAPS, { "GET /api/tracks/2/corners": [] }));
  renderInGame(<PairTimeLoss gameId="acc" lap={LAPS[1]!} reference={LAPS[0]!} />);
  expect(await screen.findByTestId("time-loss-no-corners")).toBeDefined();
  expect(screen.getByTestId("time-loss-map")).toBeDefined();
  expect(screen.getByTestId("time-loss-charts")).toBeDefined();
  expect(screen.queryByTestId("corner-card")).toBeNull();
});

test("a selected corner shows the line of every other lap, and selecting it again hides them", async () => {
  const { user } = await openView([...LAPS, lapMeta(104), lapMeta(105, { isValid: false })]);
  await readLoss("time-loss-view");
  const corner = screen.getAllByTestId("corner-loss-row")[1]!;
  expect(screen.queryAllByTestId("lap-line")).toHaveLength(0);
  await user.click(corner);
  await waitFor(() => expect(screen.queryAllByTestId("lap-line")).toHaveLength(2));
  expect(screen.getAllByTestId("reference-line")).toHaveLength(1);
  await user.click(corner);
  expect(screen.queryAllByTestId("lap-line")).toHaveLength(0);
  expect(screen.queryAllByTestId("reference-line")).toHaveLength(0);
});

test("a session with one valid lap says that time loss needs a second", async () => {
  await openView([lapMeta(101), lapMeta(102, { isValid: false })]);
  expect(await screen.findByText(NEEDS_LAP)).toBeDefined();
  expect(screen.queryByTestId("time-loss-view")).toBeNull();
});

test("a lap without another lap on its route keeps the lap list", async () => {
  const otherRoute = lapMeta(102, { freeRoamRun: { routeId: "another-route" } as LapMeta["freeRoamRun"] });
  const { user } = await openView([lapMeta(101), otherRoute, lapMeta(103)]);
  await readLoss("time-loss-view");
  const laps = () => within(screen.getByRole("region", { name: "Laps" })).getAllByRole("button");
  await user.click(laps()[1]!);
  expect(await screen.findByText(NEEDS_LAP)).toBeDefined();
  expect(laps().map((lap) => lap.textContent)).toEqual(["1best1:31.000", "2best1:32.000", "31:33.000"]);
  await user.click(laps()[2]!);
  expect((await readLoss("time-loss-view")).gap).toBe("+2.00");
});

test("a track without corner data shows the loss of the whole lap", async () => {
  await openView(LAPS, { "GET /api/tracks/2/corners": [] });
  expect((await screen.findByTestId("time-loss-no-corners")).textContent).toBe("No corner data for this track. Showing the whole lap.");
  expect(screen.getByTestId("time-loss-gap").textContent).toBe("+1.00");
  expect(screen.getByTestId("time-loss-map")).toBeDefined();
});

test("a telemetry failure offers Retry, which shows the loss", async () => {
  let failing = true;
  const answer = alignedAnswer();
  const { user } = await openView(LAPS, { "POST /api/laps/aligned-telemetry": (call: Parameters<typeof answer>[0]) => (failing ? Response.json({ error: "unavailable" }, { status: 500 }) : answer(call)) });
  const view = within(await screen.findByTestId("time-loss-view"));
  expect((await view.findByRole("alert")).textContent).toContain("Could not load telemetry for these laps.");
  failing = false;
  await user.click(view.getByRole("button", { name: "Retry" }));
  expect(await readLoss("time-loss-view")).toEqual(LOSS_OF_102);
  expect(view.queryByRole("alert")).toBeNull();
});

test("in German the view has no English words left", async () => {
  overwriteGetLocale(() => "de");
  await openView([...LAPS, lapMeta(104, { isValid: false })]);
  await readLoss("time-loss-view");
  const view = within(screen.getByTestId("time-loss-view"));
  expect(view.getByRole("heading", { name: /Kurven/ })).toBeDefined();
  expect(view.getByRole("img", { name: "Streckenkarte, eingefärbt nach Zeitverlust" })).toBeDefined();
  expect(view.getByText("ungültig")).toBeDefined();
  expect(view.queryAllByText(/\b(against|Corners|Slowest|Reference|Metres|invalid|best)\b/)).toEqual([]);
});

test("an experiment review opens the time loss of its laps and keeps it in the address", async () => {
  answerRequests(timeLossRoutes());
  const open = async (address: string) => {
    const root = createRootRoute({ component: () => <ExperimentReviewDashboard gameId="acc" laps={LAPS} /> });
    const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [address] }) });
    await router.load();
    return { router, ...renderInGame(<RouterProvider router={router as never} />) };
  };
  const first = await open("/");
  await first.user.click(await screen.findByRole("button", { name: "Time loss" }));
  expect(await readLoss("time-loss-view")).toEqual(LOSS_OF_102);
  await waitFor(() => expect(first.router.history.location.href).toContain("view=time-loss"));
  first.unmount();
  await open(first.router.history.location.href);
  expect(await readLoss("time-loss-view")).toEqual(LOSS_OF_102);
});
