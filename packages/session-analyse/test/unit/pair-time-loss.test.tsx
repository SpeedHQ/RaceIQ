import { answerRequests, controlLabels, fireEvent, renderWithQueries, screen, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import { PairTimeLoss } from "../../ui/time-loss/PairTimeLoss";
import { LAPS, timeLossRoutes } from "../support/time-loss";

afterEach(() => mock.restore());

const pairCorners = async () => (await screen.findAllByTestId("corner-loss-row")).map((row) => row.textContent);

const renderInGame = (ui: React.ReactElement) =>
  renderWithQueries(<ControlLabelsProvider labels={controlLabels}><GameRouteProvider value="acc">{ui}</GameRouteProvider></ControlLabelsProvider>);

test("Compare shows the loss of a lap, and its opposite with the laps swapped", async () => {
  answerRequests(timeLossRoutes());
  const compare = renderInGame(<PairTimeLoss gameId="acc" lap={LAPS[1]!} reference={LAPS[0]!} />);
  expect(await pairCorners()).toEqual(["T1+0.10", "T2+0.60", "T3+0.30"]);
  compare.unmount();

  renderInGame(<PairTimeLoss gameId="acc" lap={LAPS[0]!} reference={LAPS[1]!} />);
  expect(await pairCorners()).toEqual(["T1-0.10", "T2-0.60", "T3-0.30"]);
});

test("a selected corner shows the line of the reference lap, and selecting it again hides it", async () => {
  answerRequests(timeLossRoutes());
  const { user } = renderInGame(<PairTimeLoss gameId="acc" lap={LAPS[1]!} reference={LAPS[0]!} />);
  await pairCorners();
  const corner = screen.getAllByTestId("corner-loss-row")[1]!;
  expect(screen.queryAllByTestId("reference-line")).toHaveLength(0);
  await user.click(corner);
  expect(screen.getAllByTestId("reference-line")).toHaveLength(1);
  await user.click(corner);
  expect(screen.queryAllByTestId("reference-line")).toHaveLength(0);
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
