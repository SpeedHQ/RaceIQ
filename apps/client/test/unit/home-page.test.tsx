import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import type { GameId } from "@raceiq/shared/games/ids";
import { type DashboardRecentSession, type DashboardResponse, reduceDashboard } from "@raceiq/shared/racing/sessions/dashboard";
import type { LapMeta, SessionMeta } from "@raceiq/shared/racing/sessions/types";
import { afterEach, expect, mock, test } from "bun:test";
import { GameHomePage } from "../../src/components/home/GameHomePage";
import { HomePage } from "../../src/components/home/HomePage";
import { renderPage, serverError } from "../support/app-page";

const READY = { state: "ready", stage: null, error: null } as const;
const DAY_MS = 86_400_000;
const RACE_ID = 9001;

function recorded(gameId: GameId, processing: SessionMeta["processing"] = READY) {
  const session: SessionMeta = { id: RACE_ID, gameId, carId: "201", trackId: "1", createdAt: new Date(Date.now() - 60_000).toISOString(), lapCount: 1, bestLapTime: 90, ownership: "mine", processing };
  const lap: LapMeta = { id: 910, sessionId: RACE_ID, gameId, lapNumber: 1, lapTime: 90, isValid: true, classification: null, createdAt: session.createdAt, ownership: "mine", carId: "201", trackId: "1", processing };
  return { sessions: [session], laps: [lap] };
}

function serveHome(gameId: GameId, options: { data?: ReturnType<typeof recorded>; fails?: () => boolean; change?: (response: DashboardResponse) => DashboardResponse } = {}) {
  const { data = recorded(gameId), fails = () => false, change = (response: DashboardResponse) => response } = options;
  return answerRequests({
    "GET /api/dashboard": ({ search }) => fails() ? serverError() : change(reduceDashboard(data.laps, data.sessions, { from: search.get("from")!, to: search.get("to")! })),
    "GET /api/sessions": () => data.sessions,
    [`GET /api/dashboard/sessions/${RACE_ID}/recap`]: () => ({ sessionId: RACE_ID, gameId, bestLapId: 910, bestLapSec: 90, lapsTotal: 1, sparkline: [], sectors: [] }),
  });
}

const openHome = (settings = {}) => renderPage(HomePage, { path: "/", settings });
const openGame = (gameId: GameId) => renderPage(() => <GameHomePage gameId={gameId} />, { path: "/game", gameId });
const recentRows = () => screen.queryAllByRole<HTMLButtonElement>("button", { name: /lap/ });

afterEach(() => { mock.restore(); });

test("home links every game that is not hidden", async () => {
  serveHome("fm-2023");
  await openHome({ hiddenGames: ["acc", "lmu"] });
  const links = within(screen.getByRole("navigation", { name: "Game" })).getAllByRole("link");
  expect(links.map((link) => link.getAttribute("href"))).toEqual(["/fm23", "/f125", "/ac-evo", "/iracing", "/ams2", "/raceroom"]);
});

test("the period starts on this week, and another one asks for its own range", async () => {
  const calls = serveHome("fm-2023");
  const { user } = await openHome();
  const pressed = () => screen.getAllByRole("button", { pressed: true }).map((button) => button.textContent);
  const askedDays = () => {
    const { search } = calls.findLast(({ path }) => path === "/api/dashboard")!;
    return (Date.parse(search.get("to")!) - Date.parse(search.get("from")!)) / DAY_MS;
  };
  await waitFor(() => expect(recentRows()).toHaveLength(1));
  expect(pressed()).toEqual(["This week"]);
  expect(askedDays()).toBe(7);
  await user.click(screen.getByRole("button", { name: "This month" }));
  expect(pressed()).toEqual(["This month"]);
  expect(askedDays()).toBe(30);
});

test.each([["fm-2023", "/fm23"], ["f1-2025", "/f125"], ["acc", "/acc"], ["ac-evo", "/ac-evo"], ["iracing", "/iracing"]] as const)("%s: the latest session offers its analysis and its best lap's replay", async (gameId, prefix) => {
  serveHome(gameId);
  await openGame(gameId);
  await waitFor(() => expect(screen.getByRole("link", { name: "Replay" }).getAttribute("href")).toBe(`${prefix}/sessions/9001/replay/910`));
  expect(screen.getByRole("link", { name: "Analyse session" }).getAttribute("href")).toBe(`${prefix}/sessions/9001/analyse/debrief`);
});

test("a recent session opens its debrief", async () => {
  serveHome("f1-2025");
  const { user, address } = await openHome();
  await waitFor(() => expect(recentRows()[0]?.disabled).toBe(false));
  await user.click(recentRows()[0]!);
  await waitFor(() => expect(address()).toBe("/f125/sessions/9001/analyse/debrief"));
});

test("a free-roam run opens its replay and has no analysis", async () => {
  const run = { lapId: 77, routeId: "r", routeName: "Coast road", sectorTimes: [40, 50] } as DashboardRecentSession["run"];
  const asRun = (session: DashboardRecentSession) => ({ ...session, run });
  serveHome("ac-evo", { change: (response) => ({ ...response, recentSessions: response.recentSessions.map(asRun), latestSession: asRun(response.latestSession!) }) });
  const { user, address } = await openHome();
  await waitFor(() => expect(screen.getByRole("link", { name: "Replay" }).getAttribute("href")).toBe("/ac-evo/sessions/9001/replay/77"));
  expect(screen.queryByRole("link", { name: "Analyse session" })).toBeNull();
  await user.click(recentRows()[0]!);
  await waitFor(() => expect(address()).toBe("/ac-evo/sessions/9001/replay/77"));
});

test("a session that is still processed cannot be opened", async () => {
  const calls = serveHome("f1-2025", { data: recorded("f1-2025", { state: "pending", stage: null, error: null }) });
  await openHome();
  await waitFor(() => expect(recentRows()).toHaveLength(1));
  await waitFor(() => expect(calls.some(({ path }) => path === "/api/sessions")).toBe(true));
  expect(recentRows()[0]!.disabled).toBe(true);
  expect(screen.queryByRole("link", { name: "Analyse session" })).toBeNull();
});

test("a game without laps in the period says so", async () => {
  serveHome("iracing", { data: { sessions: [], laps: [] } });
  await openGame("iracing");
  expect(await screen.findByText("No iRacing laps in this period")).toBeDefined();
  expect(screen.queryByRole("link", { name: "Analyse session" })).toBeNull();
});

test("a failed load is reported and the next successful one replaces it", async () => {
  let failing = true;
  serveHome("f1-2025", { fails: () => failing });
  const { user } = await openHome();
  expect((await screen.findByRole("alert")).textContent).toBe("Session data could not be loaded.");
  failing = false;
  await user.click(screen.getByRole("button", { name: "This month" }));
  await waitFor(() => expect(recentRows()).toHaveLength(1));
  expect(screen.queryByRole("alert")).toBeNull();
});
