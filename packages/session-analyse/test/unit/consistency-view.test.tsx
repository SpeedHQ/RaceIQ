import { answerRequests, controlLabels, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { ControlLabelsProvider } from "@raceiq/client-ui/control-labels";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { ExperimentReviewDashboard } from "../../ui/ExperimentReviewDashboard";
import { SessionTimeLossRoute } from "../../ui/session-routes";
import { lapMeta, openReview } from "../support/review-page";
import { alignedAnswer, LAPS, timeLossRoutes } from "../support/time-loss";

afterEach(() => mock.restore());

const TELEMETRY = "POST /api/laps/aligned-telemetry";
/** Lap 2 gains 0.2 s in T1 and loses 0.8 s in T2 and 0.4 s in T3. */
const LAP_2_LOSS = { 102: [0, 0, 0, -0.2, -0.2, 0.2, 0.6, 0.6, 0.6, 1, 1] };
const ALL_AGAINST_BEST = { gap: "+1.50", corners: ["T10.00", "T2+1.00", "T3+0.50"], selected: "T2", counted: null };

function openView(laps: LapMeta[] = LAPS, extra: Record<string, object> = {}) {
  answerRequests(timeLossRoutes(laps, { [TELEMETRY]: alignedAnswer(laps, LAP_2_LOSS), ...extra }));
  return openReview("/acc/sessions/7/analyse/time-loss", { "time-loss": SessionTimeLossRoute });
}

const pills = (group: string) => within(screen.getByRole("group", { name: group }));
const press = (group: string, name: string) => pills(group).getByRole("button", { name });

async function readView() {
  const corners = await screen.findAllByTestId("consistency-corner");
  return {
    gap: screen.getByTestId("consistency-gap").textContent,
    corners: corners.map((corner) => corner.textContent),
    selected: within(screen.getByTestId("consistency-corner-card")).getByRole("heading").textContent,
    counted: screen.queryByTestId("consistency-counted")?.textContent ?? null,
  };
}

test("the session view opens on all laps against the best lap", async () => {
  await openView();
  expect(await readView()).toEqual(ALL_AGAINST_BEST);
  expect(screen.getByRole("link", { name: "Consistency" }).getAttribute("aria-current")).toBe("page");
  expect(pills("Laps").getAllByRole("button").map((button) => button.textContent)).toEqual(["All laps", "Lap 2", "Lap 3"]);
  expect(screen.getAllByTestId("gap-line")).toHaveLength(2);
  const card = within(screen.getByTestId("consistency-corner-card"));
  expect(card.getByText("Your time varies a lot here.")).toBeDefined();
  expect(card.getByRole("link", { name: "Fix T2 in Coaching" }).getAttribute("href")).toBe("/acc/sessions/7/analyse/coaching");
});

test("both switches change the headline, the corners and the selected corner, and keep the focus and the map mode", async () => {
  const { user } = await openView();
  await readView();
  await user.click(screen.getByRole("button", { name: /^T3\s*\+0\.50$/ }));
  expect((await readView()).selected).toBe("T3");
  await user.click(within(screen.getByRole("region", { name: "Track map colored by Time" })).getByRole("button", { name: "Speed" }));

  press("Compare with", "Theoretical best").focus();
  await user.keyboard("{Enter}");
  expect(await readView()).toEqual({ gap: "+1.20", corners: ["T1+0.20", "T2+0.67", "T3+0.33"], selected: "T2", counted: null });
  expect(document.activeElement).toBe(press("Compare with", "Theoretical best"));
  expect(screen.getByRole("region", { name: "Track map colored by Speed" })).toBeDefined();

  await user.click(press("Laps", "Lap 1"));
  expect(await readView()).toEqual({ gap: "+0.20", corners: ["T1+0.20", "T20.00", "T30.00"], selected: "T1", counted: null });
  expect(document.activeElement).toBe(press("Laps", "Lap 1"));
  expect(screen.getByText("on lap 1, against your theoretical best")).toBeDefined();

  await user.click(press("Compare with", "Best lap"));
  expect(await readView()).toEqual(ALL_AGAINST_BEST);
  expect(pills("Laps").queryByRole("button", { name: "Lap 1" })).toBeNull();
});

test("the speed chart fills loss and gain only when one lap is chosen", async () => {
  const { user } = await openView();
  await readView();
  await user.click(press("Chart", "Speed"));
  expect(screen.getAllByTestId("speed-line")).toHaveLength(2);
  expect(screen.queryByTestId("speed-loss")).toBeNull();
  await user.click(press("Laps", "Lap 2"));
  expect(screen.getAllByTestId("speed-line")).toHaveLength(1);
  expect(screen.getByTestId("speed-loss")).toBeDefined();
});

test("map modes the game does not send are disabled and say so", async () => {
  await openView();
  await readView();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Grip.*Not sent by/ }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Fuel" }).disabled).toBe(false);
});

test("a very slow lap can be chosen but does not change the average", async () => {
  const { user } = await openView([...LAPS, lapMeta(110)]);
  expect(await readView()).toMatchObject({ gap: ALL_AGAINST_BEST.gap, counted: expect.stringContaining("3 of 4 valid laps count.") });
  await user.click(press("Laps", "Lap 10"));
  expect((await readView()).gap).toBe("+9.00");
});

test("more than six laps become a list", async () => {
  await openView(Array.from({ length: 8 }, (_, index) => lapMeta(101 + index, { lapTime: 91 + index / 10 })));
  await readView();
  expect(screen.getByRole("combobox", { name: "Laps" })).toBeDefined();
  expect(screen.queryByRole("group", { name: "Laps" })).toBeNull();
});

test("a session with one valid lap asks for a second", async () => {
  await openView([lapMeta(101), lapMeta(102, { isValid: false })]);
  expect(await screen.findByText("Consistency needs a second valid lap in this session.")).toBeDefined();
});

test("a track without corner data shows the whole lap and no theoretical best", async () => {
  await openView(LAPS, { "GET /api/tracks/2/corners": [] });
  expect((await screen.findByTestId("time-loss-no-corners")).textContent).toBe("No corner data for this track. Showing the whole lap.");
  expect(screen.getByTestId("consistency-chart")).toBeDefined();
  expect(screen.getByTestId("time-loss-map")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Theoretical best" })).toBeNull();
  expect(screen.queryByTestId("consistency-corner")).toBeNull();
  expect(screen.queryByTestId("consistency-corner-card")).toBeNull();
});

test("a lap whose telemetry is missing is left out", async () => {
  const answer = alignedAnswer(LAPS, LAP_2_LOSS);
  await openView(LAPS, { [TELEMETRY]: (call: Parameters<typeof answer>[0]) => (call.body.ids.includes(102) ? Response.json({ error: "gone" }, { status: 404 }) : answer(call)) });
  expect(await readView()).toMatchObject({ gap: "+2.00", counted: expect.stringContaining("2 of 3 valid laps count.") });
});

test("a telemetry failure offers Retry, which shows the gaps", async () => {
  let failing = true;
  const answer = alignedAnswer(LAPS, LAP_2_LOSS);
  const { user } = await openView(LAPS, { [TELEMETRY]: (call: Parameters<typeof answer>[0]) => (failing ? Response.json({ error: "unavailable" }, { status: 500 }) : answer(call)) });
  const view = within(await screen.findByTestId("consistency-view"));
  expect((await view.findByRole("alert")).textContent).toContain("Could not load telemetry for these laps.");
  failing = false;
  await user.click(view.getByRole("button", { name: "Retry" }));
  expect(await readView()).toEqual(ALL_AGAINST_BEST);
});

test("an experiment review opens the consistency of its laps and keeps it in the address", async () => {
  answerRequests(timeLossRoutes(LAPS, { [TELEMETRY]: alignedAnswer(LAPS, LAP_2_LOSS) }));
  const open = async (address: string) => {
    const root = createRootRoute({ component: () => <ExperimentReviewDashboard gameId="acc" laps={LAPS} /> });
    const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [address] }) });
    await router.load();
    return { router, ...renderWithQueries(<ControlLabelsProvider labels={controlLabels}><GameRouteProvider value="acc"><RouterProvider router={router as never} /></GameRouteProvider></ControlLabelsProvider>) };
  };
  const first = await open("/");
  await first.user.click(await screen.findByRole("button", { name: "Consistency" }));
  expect(await readView()).toEqual(ALL_AGAINST_BEST);
  expect(screen.getByRole("link", { name: "Fix T2 in Coaching" }).getAttribute("href")).toContain("view=coaching");
  await waitFor(() => expect(first.router.history.location.href).toContain("view=time-loss"));
  first.unmount();
  await open(first.router.history.location.href);
  expect(await readView()).toEqual(ALL_AGAINST_BEST);
});
