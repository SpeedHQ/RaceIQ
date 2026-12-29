import { act, answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { GameId } from "@raceiq/shared/games/ids";
import { GameRouteProvider } from "@raceiq/client-platform/stores/game";
import { useState } from "react";
import { DriverProfilePage } from "../../src/components/driver/DriverProfilePage";
import { renderPage, serverError } from "../support/app-page";
import { cornerAnalysis, cornerStatus, driverOverview, driverTurn } from "../support/driver-overview";

const OVERVIEW = "GET /api/drivers/profile/overview";
const RUNS = "GET /api/drivers/profile/runs";
const PROFILE = "GET /api/drivers/profile";
const CORNERS = "GET /api/drivers/profile/corners";
const CORNER_STATUS = "GET /api/drivers/profile/corners/build";
const CORNER_BUILD = "POST /api/drivers/profile/corners/build";
const BACKFILL = "POST /api/lap-insights/backfill";
const COASTING = { id: "driving-coasting", trait: "braking", lapsAffected: 12, lapsChecked: 12, medianTimeLossS: 5 } as const;

const run = (plan: object | null, overrides: object = {}) => ({ id: 1, status: "succeeded", plan: plan && JSON.stringify(plan), error: null, createdAt: "2026-07-01T00:00:00.000Z", ...overrides });
const runs = (list: ReturnType<typeof run>[] = [], overrides: object = {}) => ({ state: "succeeded", enabled: true, configured: true, latest: list[0] ?? null, runs: list, ...overrides });
const summary = (headline: string) => ({ headline, summary: "How you drive." });
const openDriver = (gameId: GameId = "f1-2025") => renderPage(DriverProfilePage, { path: "/f125/driver", gameId });
const card = (heading: string) => within(screen.getByRole("heading", { name: heading }).closest("section")!);
const page = (processed: number, errors: number, nextAfterLapId: number | null) => ({ processed, errors, nextAfterLapId });

afterEach(() => { mock.restore(); });

test("a failed overview stays in its section and can be loaded again", async () => {
  let fails = true;
  answerRequests({ [OVERVIEW]: () => (fails ? serverError() : driverOverview()), [RUNS]: () => runs() });
  const { user } = await openDriver();
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("Could not load your overview.");
  await user.click(screen.getByRole("button", { name: "Details" }));
  expect(screen.getByRole("heading", { name: "Run history" })).toBeDefined();
  fails = false;
  await user.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await screen.findByRole("region", { name: "Career record" })).toBeDefined();
});

test("failed details stay inside Details", async () => {
  answerRequests({ [OVERVIEW]: () => driverOverview(), [RUNS]: () => runs(), [PROFILE]: serverError, [CORNER_STATUS]: () => cornerStatus(), [CORNERS]: () => cornerAnalysis() });
  const { user } = await openDriver();
  await user.click(await screen.findByRole("button", { name: "Details" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not load details.");
  expect(screen.getByRole("region", { name: "Career record" })).toBeDefined();
  expect(screen.getByRole("heading", { name: "Run history" })).toBeDefined();
});

test("Details shows the measurements it loads", async () => {
  answerRequests({ [OVERVIEW]: () => driverOverview(), [RUNS]: () => runs(), [PROFILE]: () => ({ gameName: "F1 25", fingerprint: { confidence: "high", style: null, notes: ["Few wet laps"] } }) });
  const { user } = await openDriver();
  await user.click(await screen.findByRole("button", { name: "Details" }));
  expect(await screen.findByRole("heading", { name: "Driving style" })).toBeDefined();
  expect(card("Data caveats").getByText("Few wet laps")).toBeDefined();
});

/** Collects the two-second status polls so a test decides when one happens. */
function holdStatusPolls() {
  const polls = new Map<unknown, () => void>();
  const { setInterval: startInterval, clearInterval: stopInterval } = globalThis;
  spyOn(globalThis, "setInterval").mockImplementation(((run: () => void, delay?: number, ...rest: unknown[]) => {
    if (delay !== 2_000) return startInterval(run, delay, ...rest);
    const id = Symbol("poll");
    polls.set(id, run);
    return id;
  }) as never);
  spyOn(globalThis, "clearInterval").mockImplementation(((id: Parameters<typeof clearInterval>[0]) => {
    if (!polls.delete(id)) stopInterval(id);
  }) as never);
  return polls;
}

test("analysing corners waits for Details, polls while it runs, then shows the new turns", async () => {
  const polls = holdStatusPolls();
  let status = cornerStatus({ eligibleSessions: 3, builtSessions: 1 });
  let analysis = cornerAnalysis([driverTurn({ cornerLabel: "Old turn" })]);
  const calls = answerRequests({
    [OVERVIEW]: () => driverOverview(), [RUNS]: () => runs(), [CORNERS]: () => analysis, [CORNER_STATUS]: () => status,
    [CORNER_BUILD]: () => (status = cornerStatus({ state: "building", eligibleSessions: 3, builtSessions: 1, run: { done: 0, total: 2, failed: 0 } })),
  });
  const cornerCalls = () => calls.filter(({ path }) => path.includes("/corners"));
  const { user } = await openDriver();
  await screen.findByRole("region", { name: "Career record" });
  expect(cornerCalls()).toHaveLength(0);

  await user.click(screen.getByRole("button", { name: "Details" }));
  expect(await screen.findByText(/Old turn/)).toBeDefined();
  expect(polls.size).toBe(0);
  await user.click(await screen.findByRole("button", { name: "Analyse 2 sessions" }));
  expect(await screen.findByText("0 of 2 sessions analysed")).toBeDefined();
  expect(cornerCalls().find(({ method }) => method === "POST")).toMatchObject({ gameId: "f1-2025", body: { mode: "missing" } });

  const poll = async () => { await act(async () => { for (const run of [...polls.values()]) run(); }); };
  analysis = cornerAnalysis([driverTurn({ cornerLabel: "First new turn" })]);
  status = cornerStatus({ state: "building", eligibleSessions: 3, builtSessions: 2, run: { done: 1, total: 2, failed: 0 } });
  await poll();
  expect(await screen.findByText("1 of 2 sessions analysed")).toBeDefined();
  expect(await screen.findByText(/First new turn/)).toBeDefined();

  analysis = cornerAnalysis([driverTurn({ cornerLabel: "Last new turn" })]);
  status = cornerStatus({ eligibleSessions: 3, builtSessions: 3, run: { done: 2, total: 2, failed: 0 } });
  await poll();
  expect(await screen.findByText(/Last new turn/)).toBeDefined();
  expect(screen.queryByText(/sessions analysed/)).toBeNull();
  expect(screen.queryByRole("button", { name: /^Analyse / })).toBeNull();
  expect(polls.size).toBe(0);
});

test.each([
  [409, "Paused while you are driving. Start again after your session."],
  [503, "Corner analysis is not available on this computer."],
])("a %i answer to analysing corners is explained in its card and leaves the rest of Details usable", async (status, text) => {
  answerRequests({
    [OVERVIEW]: () => driverOverview(), [RUNS]: () => runs(), [PROFILE]: () => ({ gameName: "F1 25", fingerprint: { confidence: "high", style: null, notes: ["Few wet laps"] } }),
    [CORNERS]: () => cornerAnalysis([]), [CORNER_STATUS]: () => cornerStatus({ builtSessions: 0 }), [CORNER_BUILD]: () => Response.json({ error: "Refused", code: "refused" }, { status }),
  });
  const { user } = await openDriver();
  await user.click(await screen.findByRole("button", { name: "Details" }));
  await user.click(await screen.findByRole("button", { name: "Analyse 12 sessions" }));
  expect(await card("Corner repeatability").findByText(text)).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(card("Data caveats").getByText("Few wet laps")).toBeDefined();
  expect(screen.getByRole("heading", { name: "Run history" })).toBeDefined();
});

test("analysing the remaining laps shows progress, then the new coverage", async () => {
  const held = Promise.withResolvers<object>();
  let analysedLaps = 5;
  const calls = answerRequests({
    [OVERVIEW]: () => driverOverview({ coverage: { eligibleLaps: 20, analysedLaps, currentAnalysedLaps: analysedLaps } }),
    [RUNS]: () => runs(),
    [BACKFILL]: () => held.promise,
  });
  const { user } = await openDriver();
  await user.click(await screen.findByRole("button", { name: "Analyse remaining laps" }));
  expect(await screen.findByText(/Analysing laps/)).toBeDefined();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Analyse remaining laps" }).disabled).toBe(true);
  analysedLaps = 20;
  held.resolve(page(15, 0, null));
  await waitFor(() => expect(screen.getByText(/20 of 20 laps/)).toBeDefined());
  expect(screen.queryByText(/Analysing laps/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Analyse remaining laps" })).toBeNull();
  expect(calls.find(({ method }) => method === "POST")?.body).toMatchObject({ gameId: "f1-2025", since: "2026-01-30T00:00:00.000Z" });
});

test("a stopped lap analysis is reported until a later run succeeds, and one bad page does not stop the rest", async () => {
  const answers: (Response | object)[] = [serverError(), page(1, 1, 1), page(1, 0, null), page(1, 0, null)];
  const calls = answerRequests({
    [OVERVIEW]: () => driverOverview({ coverage: { eligibleLaps: 20, analysedLaps: 5, currentAnalysedLaps: 5 } }),
    [RUNS]: () => runs(),
    [BACKFILL]: () => answers.shift()!,
  });
  const { user } = await openDriver();
  const analyse = await screen.findByRole<HTMLButtonElement>("button", { name: "Analyse remaining laps" });
  await user.click(analyse);
  expect((await card("Style fingerprint").findByRole("alert")).textContent).toContain("Lap analysis stopped.");
  await user.click(analyse);
  await waitFor(() => expect(calls.filter(({ path }) => path.endsWith("backfill")).map(({ body }) => body!.afterLapId)).toEqual([undefined, undefined, 1]));
  expect((await card("Style fingerprint").findByRole("alert")).textContent).toContain("Lap analysis stopped.");
  await waitFor(() => expect(analyse.disabled).toBe(false));
  await user.click(analyse);
  await waitFor(() => expect(card("Style fingerprint").queryByRole("alert")).toBeNull());
});

test("an answer for the previous game never replaces the game on screen", async () => {
  const held = Promise.withResolvers<object>();
  answerRequests({
    [OVERVIEW]: ({ gameId }) => (gameId === "f1-2025" ? held.promise : driverOverview({ gameId: "acc" })),
    [RUNS]: () => runs(),
  });
  let show = (_: GameId) => {};
  function Switching() {
    const [gameId, setGameId] = useState<GameId>("f1-2025");
    show = setGameId;
    return <GameRouteProvider value={gameId}><DriverProfilePage /></GameRouteProvider>;
  }
  await renderPage(Switching, { path: "/f125/driver" });
  act(() => show("acc"));
  const career = await screen.findByRole("region", { name: "Career record" });
  await act(async () => { held.resolve(driverOverview({ career: { ...driverOverview().career, laps: 987_654 } })); });
  expect(within(career).getByText("1,284")).toBeDefined();
  expect(screen.queryByText("987,654")).toBeNull();
});

test("advice sits on its fault, and a failed run keeps the last good summary", async () => {
  const good = { ...summary("Good advice run"), advice: [{ faultId: COASTING.id, action: "Keep a little throttle." }] };
  let list = [run(good)];
  const calls = answerRequests({
    [OVERVIEW]: () => driverOverview({ faults: [COASTING] }),
    [RUNS]: () => runs(list, { state: list[0]!.status }),
    "POST /api/drivers/profile/runs": () => {
      list = [run(null, { id: 2, status: "failed", error: "Unknown fault" }), run(good)];
      return { state: "failed", run: null };
    },
  });
  const { user } = await openDriver();
  const advised = () => screen.getByText(/Keep a little throttle/).closest("li")!.textContent;
  await screen.findByText("Good advice run");
  await waitFor(() => expect(advised()).toContain("Coasting"));
  expect(advised()).toContain("AI suggestion");
  expect(card("AI summary").getByText(/Last 90 days/)).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Refresh AI summary" }));
  expect((await card("AI summary").findByRole("alert")).textContent).toContain("Unknown fault");
  expect(calls.some(({ method, search }) => method === "POST" && search.get("runNow") === "true")).toBe(true);
  expect(card("AI summary").getByText("Good advice run")).toBeDefined();
  expect(advised()).toContain("Coasting");
});

test("an old summary reads as out of date, and advice for a fault that is gone is hidden", async () => {
  let list = [run(summary("Old format run"))];
  answerRequests({ [OVERVIEW]: () => driverOverview({ faults: [COASTING] }), [RUNS]: () => runs(list) });
  const old = await openDriver();
  await screen.findByText("Old format run");
  const aiCard = card("AI summary");
  expect(aiCard.getByText(/Latest 30 laps.*Run on/)).toBeDefined();
  expect(aiCard.getByText("This summary was written in an older format.", { exact: false })).toBeDefined();
  old.unmount();

  list = [run({ ...summary("Stale advice run"), advice: [{ faultId: "driving-kerb-riding", action: "Stale kerb action." }] })];
  await openDriver();
  await screen.findByText("Stale advice run");
  expect(await screen.findByText("Coasting")).toBeDefined();
  expect(screen.queryByText("Stale kerb action.")).toBeNull();
  expect(screen.queryByText("AI suggestion")).toBeNull();
});

test("without a provider the page says so once and cannot refresh the summary", async () => {
  answerRequests({ [OVERVIEW]: () => driverOverview(), [RUNS]: () => runs([], { state: "not-configured", configured: false }) });
  await openDriver();
  expect(await screen.findAllByText("Provider not configured")).toHaveLength(1);
  await screen.findByRole("region", { name: "Career record" });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Refresh AI summary" }).disabled).toBe(true);
});

test.each([["fm-2023", "/fm23/sessions"], ["f1-2025", "/f125/sessions"], ["acc", "/acc/sessions"], ["ac-evo", "/ac-evo/sessions"], ["iracing", "/iracing/sessions"]] as const)("%s: the lap button opens the game's sessions and distance follows the unit setting", async (gameId, sessions) => {
  answerRequests({ [OVERVIEW]: (call) => driverOverview({ gameId: call.gameId as GameId }), [RUNS]: () => runs() });
  const { user, address } = await renderPage(DriverProfilePage, { path: "/start", gameId, settings: { unit: "imperial" } });
  expect(await screen.findByText("3,983 mi")).toBeDefined();
  await user.click(screen.getByRole("button", { name: /^All .+ laps$/ }));
  await waitFor(() => expect(address()).toBe(sessions));
});
