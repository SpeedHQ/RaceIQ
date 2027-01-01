import { act, answerRequests, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { SessionEventBoundary } from "@raceiq/shared/racing/sessions/types";
import { gameStore } from "@raceiq/client-platform/stores/game";
import { lapMeta, openSessions, sectorRecap, sessionMeta, sessionRoutes, widenWorkspace } from "../support/sessions-page";

beforeEach(() => { localStorage.setItem("raceiq:sessions-view", "list"); });
afterEach(() => { mock.restore(); localStorage.clear(); });

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-session-row]")];
const events = () => [...document.querySelectorAll<HTMLElement>("[data-session-event]")];
const stage = (id: number, kind: string) => document.querySelector<HTMLElement>(`[data-session-event="${id}"] [data-session-stage="${kind}"]`)!;
const panels = () => document.querySelectorAll("[data-session-panel]").length;

test("sessions come 25 to a page, and a new search starts again at the first page", async () => {
  const sessions = Array.from({ length: 26 }, (_, index) => sessionMeta(index + 1, { notes: "wet" }));
  answerRequests(sessionRoutes(sessions, sessions.map(({ id }) => lapMeta(id + 100, id))));
  const { user } = await openSessions("/fm23/sessions");
  expect(await screen.findByText("Showing 1–25 of 26")).toBeDefined();
  expect(rows()).toHaveLength(25);
  button("Next").focus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("Showing 26–26 of 26")).toBeDefined();
  expect(rows()).toHaveLength(1);
  expect(button("Next").disabled).toBe(true);
  expect(button("Prev").disabled).toBe(false);

  const search = screen.getByPlaceholderText("Search track, car or note");
  await user.type(search, "zz");
  expect(screen.getByText("No sessions match")).toBeDefined();
  await user.clear(search);
  expect(screen.getByText("Showing 1–25 of 26")).toBeDefined();
});

const searchBox = () => screen.getByPlaceholderText<HTMLInputElement>("Search track, car or note");

test("an address with search text and favourites restores both controls and the same rows", async () => {
  const sessions = [sessionMeta(1, { notes: "wet", isFavorite: true }), sessionMeta(2, { notes: "wet" }), sessionMeta(3, { notes: "dry", isFavorite: true })];
  answerRequests(sessionRoutes(sessions, sessions.map(({ id }) => lapMeta(id + 100, id))));
  await openSessions("/fm23/sessions?q=wet&favorites=true");
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]!.textContent).toContain("wet");
  expect(searchBox().value).toBe("wet");
  expect(button("Favourites").getAttribute("aria-pressed")).toBe("true");
});

test("typed filters go to the address without spaces around them, and reopening it shows the same rows", async () => {
  const sessions = [sessionMeta(1, { notes: "911 test", isFavorite: true }), sessionMeta(2, { notes: "wet" })];
  answerRequests(sessionRoutes(sessions, sessions.map(({ id }) => lapMeta(id + 100, id))));
  const first = await openSessions("/fm23/sessions");
  await waitFor(() => expect(rows()).toHaveLength(2));
  await first.user.type(searchBox(), " 911 ");
  expect(searchBox().value).toBe(" 911 ");
  await waitFor(() => expect(first.router.state.location.search).toEqual({ q: "911" }));
  expect(rows()).toHaveLength(1);
  await first.user.click(button("Favourites"));
  await waitFor(() => expect(first.router.state.location.search).toEqual({ q: "911", favorites: true }));
  const shared = first.address();
  await first.user.click(button("Favourites"));
  await first.user.clear(searchBox());
  await waitFor(() => expect(first.address()).toBe("/fm23/sessions"));
  first.unmount();

  await openSessions(shared);
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(searchBox().value).toBe("911");
  expect(button("Favourites").getAttribute("aria-pressed")).toBe("true");
});

test("a filter starts at the first page and keeps the selection; Back returns to the earlier filter and page", async () => {
  const sessions = Array.from({ length: 26 }, (_, index) => sessionMeta(index + 1, { notes: "wet", isFavorite: true }));
  answerRequests(sessionRoutes(sessions, sessions.map(({ id }) => lapMeta(id + 100, id))));
  const { user, router, address } = await openSessions("/fm23/sessions");
  await screen.findByText("Showing 1–25 of 26");
  await user.click(button("Next"));
  await screen.findByText("Showing 26–26 of 26");
  await user.click(within(rows()[0]!).getByRole("checkbox"));

  await user.click(searchBox());
  await user.paste("wet");
  await screen.findByText("Showing 1–25 of 26");
  expect(button("Clear")).toBeDefined();
  await user.click(button("Next"));
  await screen.findByText("Showing 26–26 of 26");
  await user.click(button("Favourites"));
  await screen.findByText("Showing 1–25 of 26");
  expect(address()).toBe("/fm23/sessions?q=wet&favorites=true");

  act(() => router.history.back());
  await screen.findByText("Showing 26–26 of 26");
  await waitFor(() => expect(button("Favourites").getAttribute("aria-pressed")).toBe("false"));
  expect(searchBox().value).toBe("wet");
  act(() => router.history.back());
  await waitFor(() => expect(searchBox().value).toBe(""));
  expect(screen.getByText("Showing 26–26 of 26")).toBeDefined();
  expect(within(rows()[0]!).getByRole<HTMLInputElement>("checkbox").checked).toBe(true);
  act(() => router.history.forward());
  await waitFor(() => expect(searchBox().value).toBe("wet"));
  expect(screen.getByText("Showing 26–26 of 26")).toBeDefined();
});

test("a hand-written address with a number as search text filters by it", async () => {
  const sessions = [sessionMeta(1, { notes: "911 test" }), sessionMeta(2, { notes: "wet" })];
  answerRequests(sessionRoutes(sessions, sessions.map(({ id }) => lapMeta(id + 100, id))));
  await openSessions("/fm23/sessions?q=911");
  await waitFor(() => expect(rows()).toHaveLength(1));
  expect(rows()[0]!.textContent).toContain("911 test");
  expect(searchBox().value).toBe("911");
});

/** One race a day, newest first, so session 26 is alone on the second page in both views. */
function twoPages(extra: Parameters<typeof sessionMeta>[1] = {}) {
  const sessions = Array.from({ length: 26 }, (_, index) => sessionMeta(index + 1, { sessionType: "race", notes: "wet", createdAt: new Date(Date.UTC(2026, 10, 30 - index, 12)).toISOString(), ...extra }));
  return sessionRoutes(sessions, sessions.map(({ id, createdAt }) => lapMeta(id + 100, id, { createdAt })));
}

/** Holds back every navigation that starts after `hold`, as the app does while it checks access. */
function navigationGate() {
  let gate = Promise.resolve();
  return {
    beforeLoad: () => gate,
    hold: () => {
      const held = Promise.withResolvers<void>();
      gate = held.promise;
      return () => act(async () => held.resolve());
    },
  };
}

test("Back from an open stage on the second page returns to the first page of the unfiltered list", async () => {
  localStorage.clear();
  answerRequests(twoPages());
  const { beforeLoad, hold } = navigationGate();
  const { user, router, address } = await openSessions("/fm23/sessions", undefined, { beforeLoad });
  await screen.findByText("Showing 1–25 of 26");
  await user.click(searchBox());
  await user.paste("wet");
  await waitFor(() => expect(address()).toBe("/fm23/sessions?q=wet"));
  await user.click(button("Next"));
  await screen.findByText("Showing 26–26 of 26");
  await user.click(stage(26, "race"));
  await waitFor(() => expect(stage(26, "race").dataset.state).toBe("open"));

  const release = hold();
  await act(async () => router.history.back());
  await release();
  await waitFor(() => expect(router.state.status).toBe("idle"));
  expect(screen.getByText("Showing 1–25 of 26")).toBeDefined();
  expect(searchBox().value).toBe("");
  expect(address()).toBe("/fm23/sessions");
  expect(router.state.location.state).not.toHaveProperty("sessionsPage");
});

test("leaving with a stage open keeps the page in place and the destination's own state", async () => {
  localStorage.clear();
  answerRequests(twoPages());
  const { beforeLoad, hold } = navigationGate();
  const { user, router, address } = await openSessions("/fm23/sessions", undefined, { beforeLoad });
  await screen.findByText("Showing 1–25 of 26");
  await user.click(button("Next"));
  await screen.findByText("Showing 26–26 of 26");
  await user.click(stage(26, "race"));
  await waitFor(() => expect(stage(26, "race").dataset.state).toBe("open"));

  const release = hold();
  await act(async () => { void router.navigate({ to: "/fm23/sessions/26/replay/126", hash: "lap", state: { marker: "kept" } } as never); });
  expect(screen.getByText("Showing 26–26 of 26")).toBeDefined();
  expect(stage(26, "race").dataset.state).toBe("open");
  await release();
  await screen.findByText("Another page");
  expect(address()).toBe("/fm23/sessions/26/replay/126#lap");
  expect(router.state.location.state).toMatchObject({ marker: "kept" });
  expect(router.state.location.state).not.toHaveProperty("sessionsPage");
});

test.each([
  ["list", "mine", "Mine"], ["list", "others", "Others"],
  ["events", "mine", "Mine"], ["events", "others", "Others"],
] as const)("coming back from an opponent replay in the %s view finds the session under %s once", async (view, ownership, tabName) => {
  localStorage.setItem("raceiq:sessions-view", view);
  answerRequests(twoPages({ ownership }));
  const { user } = await openSessions("/fm23/sessions", undefined, { historyState: { opponentReplayReturnSessionId: 26 } });
  await screen.findByText("Showing 26–26 of 26");
  expect(button(tabName).getAttribute("aria-pressed")).toBe("true");
  const session = () => view === "list" ? rows()[0]!.dataset.state : stage(26, "race").dataset.state;
  await waitFor(() => expect(session()).toBe(view === "list" ? "selected" : "open"));

  await user.click(button("Prev"));
  await screen.findByText("Showing 1–25 of 26");
  await user.click(button("Favourites"));
  await user.click(button("Favourites"));
  expect(await screen.findByText("Showing 1–25 of 26")).toBeDefined();
});

test("a row's track name and outline open the track, the rest of the row opens its laps", async () => {
  answerRequests(sessionRoutes([sessionMeta(1)], [lapMeta(101, 1)]));
  const { user, router, address } = await openSessions("/fm23/sessions");
  await screen.findByRole("link", { name: "Fixture Ring" });
  for (const link of [0, 1]) {
    fireEvent.click(rows()[0]!.querySelectorAll("a")[link]!, { ctrlKey: true });
    expect(rows()[0]!.dataset.state).toBeUndefined();
    await user.click(rows()[0]!.querySelectorAll("a")[link]!);
    expect(address()).toBe("/fm23/tracks/2");
    act(() => router.history.back());
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]!.dataset.state).toBeUndefined();
  }
  await user.click(rows()[0]!);
  expect(rows()[0]!.dataset.state).toBe("selected");
});

test("a note is saved for its session, and a cancelled deletion deletes nothing", async () => {
  const calls = answerRequests({ ...sessionRoutes([sessionMeta(1), sessionMeta(2, { createdAt: "2026-11-01T12:00:00Z" })], [lapMeta(101, 1), lapMeta(102, 2)]), "PATCH /api/sessions/1/notes": { success: true } });
  const { user } = await openSessions("/fm23/sessions");
  await screen.findAllByRole("link", { name: "Fixture Ring" });
  await user.click(rows()[0]!.querySelector(".ses-note")!);
  const note = within(await screen.findByRole("dialog"));
  await user.type(note.getByRole("textbox"), "new tyres");
  await user.click(note.getByRole("button", { name: "Save" }));
  expect(calls.filter(({ method }) => method === "PATCH")).toMatchObject([{ path: "/api/sessions/1/notes", body: { notes: "new tyres" } }]);

  await user.click(within(rows()[0]!).getByRole("checkbox"));
  await user.click(button("Delete"));
  expect(screen.getByText("This cannot be undone.")).toBeDefined();
  await user.click(button("Cancel"));
  expect(button("Delete")).toBeDefined();
  expect(calls.some(({ path }) => path.endsWith("bulk-delete"))).toBe(false);
});

test("the ownership tabs follow the address and say when they list nothing", async () => {
  answerRequests(sessionRoutes([sessionMeta(1)], [lapMeta(101, 1)]));
  const { user, address } = await openSessions("/ac-evo/sessions?tab=others", "ac-evo");
  expect(await screen.findByText("No sessions from other drivers yet")).toBeDefined();
  expect(button("Others").getAttribute("aria-pressed")).toBe("true");
  await user.click(button("Mine"));
  expect(address()).toBe("/ac-evo/sessions");
  expect(button("Mine").getAttribute("aria-pressed")).toBe("true");
  expect(rows()).toHaveLength(1);
});

test("the page says that sessions load, and reports a failed list", async () => {
  const list = Promise.withResolvers<Response>();
  answerRequests({ "GET /api/laps": [], "GET /api/sessions": () => list.promise });
  await openSessions("/fm23/sessions");
  expect(await screen.findByText("Loading...")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => list.resolve(Response.json({ error: "outage" }, { status: 503 })));
  expect((await screen.findByRole("alert")).textContent).toContain("Error");
  expect(screen.queryByText("Loading...")).toBeNull();
});

test("the chosen view is remembered, and an unknown open recording opens nothing", async () => {
  localStorage.clear();
  answerRequests(sessionRoutes([sessionMeta(1)], [lapMeta(101, 1)]));
  const first = await openSessions("/fm23/sessions?open=999999999");
  await waitFor(() => expect(events()).toHaveLength(1));
  expect(panels()).toBe(0);
  await first.user.click(button("List"));
  expect([rows().length, events().length]).toEqual([1, 0]);
  first.unmount();

  const { user } = await openSessions("/fm23/sessions");
  await waitFor(() => expect(rows()).toHaveLength(1));
  await user.click(button("Events"));
  await waitFor(() => expect(events()).toHaveLength(1));
});

/** One evening: practice, qualifying, race; an hour later another race and an empty one. */
function evening() {
  const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 18, minute)).toISOString();
  const sessions = [
    sessionMeta(1, { sessionType: "practice", createdAt: at(0) }), sessionMeta(2, { sessionType: "qualifying", createdAt: at(10) }), sessionMeta(3, { sessionType: "race", createdAt: at(20) }),
    sessionMeta(4, { sessionType: "race", createdAt: at(90) }), sessionMeta(5, { sessionType: "race", createdAt: at(200), lapCount: 0 }),
  ];
  return { sessions, laps: [1, 2, 3, 4].map((id) => lapMeta(100 + id, id, { createdAt: sessions[id - 1]!.createdAt })) };
}

test("a driver opens, switches and closes the stages of an event, and finds the open one again", async () => {
  localStorage.clear();
  const { sessions, laps } = evening();
  answerRequests(sessionRoutes(sessions, laps));
  const { user, router, address } = await openSessions("/fm23/sessions");
  await waitFor(() => expect(events()).toHaveLength(2));
  expect(events()[1]!.querySelectorAll("[data-session-stage]")).toHaveLength(3);
  await user.click(button("Show empty"));
  expect(events()).toHaveLength(3);
  await user.click(button("Show empty"));

  const practiceLaps = within(stage(1, "practice")).getByRole("button", { name: /lap/ });
  practiceLaps.focus();
  await user.keyboard("{Enter}");
  expect(practiceLaps.getAttribute("aria-expanded")).toBe("true");
  expect(address()).toBe("/fm23/sessions?open=1");
  expect(screen.getByRole("columnheader", { name: "Time" })).toBeDefined();
  await user.click(stage(1, "qualifying"));
  expect(address()).toBe("/fm23/sessions?open=2");
  expect([stage(1, "practice").dataset.state, panels()]).toEqual(["closed", 1]);
  await user.click(stage(1, "qualifying"));
  expect(panels()).toBe(0);

  await user.click(stage(1, "race"));
  await user.click(within(stage(1, "race")).getByRole("button", { name: "Analyse Session" }));
  expect(address()).toBe("/fm23/sessions/3/analyse/debrief");
  act(() => router.history.back());
  await waitFor(() => expect(stage(1, "race").dataset.state).toBe("open"));
});

test("on a wide window the laps open beside the list, one event at a time", async () => {
  localStorage.clear();
  widenWorkspace();
  const { sessions, laps } = evening();
  answerRequests(sessionRoutes(sessions, laps));
  const { user, address } = await openSessions("/fm23/sessions");
  await waitFor(() => expect(events()).toHaveLength(2));
  const focus = () => document.querySelector<HTMLElement>("[data-session-focus]")!;
  const lapsButton = () => within(stage(1, "practice")).getByRole("button", { name: /lap/i });

  await user.click(lapsButton());
  expect(address()).toBe("/fm23/sessions?open=1");
  expect(within(focus()).getByRole("columnheader", { name: "Time" })).toBeDefined();
  expect(panels()).toBe(1);

  await user.click(events()[0]!);
  expect(panels()).toBe(0);
  await user.click(lapsButton());
  expect(within(focus()).getByRole("columnheader", { name: "Time" })).toBeDefined();
  await user.click(lapsButton());
  expect(panels()).toBe(0);
});

test("the event last used shows its sectors and stints, and filtering it out shows the first event", async () => {
  localStorage.clear();
  widenWorkspace();
  gameStore.setState({ gameId: "fm-2023" });
  try {
    const { sessions, laps } = evening();
    sessions[3]!.notes = "wet";
    const calls = answerRequests({
      ...sessionRoutes(sessions, laps),
      "GET /api/sessions/1/recap": sectorRecap(1, [{ index: 1, bestLapSec: 28.5, sessionBestSec: 28.111, allTimeBestSec: 28.4, status: "record" }, { index: 2, bestLapSec: 61.5, sessionBestSec: 61.5, allTimeBestSec: 60, status: "session-best" }]),
      "GET /api/sessions/4/recap": sectorRecap(4, [{ index: 1, bestLapSec: 33.333, sessionBestSec: 33.333, allTimeBestSec: 30, status: "session-best" }]),
    });
    const { user } = await openSessions("/fm23/sessions");
    const focus = () => document.querySelector<HTMLElement>("[data-session-focus]")!;
    const current = () => events().filter((event) => event.getAttribute("aria-current") === "true").map((event) => event.dataset.sessionEvent);
    const detailSessions = () => [...new Set(calls.flatMap(({ path }) => /^\/api\/sessions\/(\d+)\/recap$/.exec(path)?.[1] ?? []))].sort();
    await waitFor(() => expect(focus().textContent).toContain("S1 33.333"));
    expect(current()).toEqual(["4"]);
    expect(detailSessions()).toEqual(["4"]);

    await user.click(within(stage(1, "practice")).getByRole("checkbox"));
    expect(current()).toEqual(["1"]);
    expect(within(within(focus()).getByRole("list", { name: "Stints" })).getAllByRole("listitem")[0]!.textContent).toBe("1 Practice");
    await waitFor(() => expect(focus().textContent).toContain("S1 28.111"));
    expect(within(focus()).getByText("28.111").className).toBe("ses-best");
    expect(focus().textContent).toContain("S2 1:01.500");

    await user.type(screen.getByPlaceholderText("Search track, car or note"), "wet");
    await waitFor(() => expect(current()).toEqual(["4"]));
    await waitFor(() => expect(focus().textContent).toContain("S1 33.333"));
  } finally {
    act(() => gameStore.setState({ gameId: null }));
  }
});

test("selecting a stage opens nothing, and select all takes every stage", async () => {
  localStorage.clear();
  const { sessions, laps } = evening();
  answerRequests(sessionRoutes(sessions, laps));
  const { user } = await openSessions("/fm23/sessions");
  await waitFor(() => expect(events()).toHaveLength(2));
  const checked = () => [1, 2, 3, 4].map((id) => (within(stage(id === 4 ? 4 : 1, ["practice", "qualifying", "race", "race"][id - 1]!)).getByRole<HTMLInputElement>("checkbox")).checked);
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  await user.click(within(stage(1, "qualifying")).getByRole("checkbox"));
  expect([checked(), panels()]).toEqual([[false, true, false, false], 0]);
  await user.click(button("Clear"));
  expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
  await user.click(screen.getByRole("checkbox", { name: "Select all" }));
  expect(checked()).toEqual([true, true, true, true]);
  await user.click(screen.getByRole("checkbox", { name: "Select all" }));
  expect(checked()).toEqual([false, false, false, false]);
});

test("a failed split is undone with an alert; saved splits and merges move the stages", async () => {
  localStorage.clear();
  const { sessions, laps } = evening();
  let failing = true;
  const boundary = (id: number) => ({ body }: { body: unknown }) => {
    if (failing) return Response.json({}, { status: 404 });
    sessions[id - 1]!.eventBoundary = (body as { boundary: SessionEventBoundary }).boundary;
    return { success: true };
  };
  answerRequests({ ...sessionRoutes(sessions, laps), "PATCH /api/sessions/3/event-boundary": boundary(3), "PATCH /api/sessions/4/event-boundary": boundary(4) });
  const { user, address } = await openSessions("/fm23/sessions");
  await waitFor(() => expect(events()).toHaveLength(2));
  await user.click(stage(1, "race"));
  await user.click(button("Split into new event from here"));
  expect((await screen.findByRole("alert")).textContent).toContain("Could not change the event");
  expect(events()).toHaveLength(2);

  failing = false;
  await user.click(button("Split into new event from here"));
  await waitFor(() => expect(events()).toHaveLength(3));
  expect(screen.queryByRole("alert")).toBeNull();
  const merge = async (id: number) => user.click(within(events().find((event) => event.dataset.sessionEvent === String(id))!).getByRole("button", { name: "Merge with previous" }));
  await merge(3);
  await waitFor(() => expect(events()).toHaveLength(2));
  await merge(4);
  await waitFor(() => expect(events()).toHaveLength(1));
  expect(sessions.map((session) => session.eventBoundary)).toEqual([undefined, undefined, "join", "join", undefined]);
  await user.click(button(/^Attempt 2/));
  expect(address()).toBe("/fm23/sessions?open=4");
});

const preview = (extra: object) => ({ candidateSessionIds: [], protectedSessionIds: [], unavailableSessionIds: [], fileCount: 0, reclaimableBytes: 0, games: [], ...extra });

async function openCleanup(answer: ReturnType<typeof preview>) {
  const calls = answerRequests({
    ...sessionRoutes([sessionMeta(1)], [lapMeta(101, 1)]), "POST /api/storage/session-cleanup/preview": answer,
    "POST /api/storage/session-cleanup": { ...answer, cleanedSessionIds: answer.candidateSessionIds, deletedFiles: 0, freedBytes: 0, failed: [] },
  });
  const { user } = await openSessions("/fm23/sessions");
  await waitFor(() => expect(rows()).toHaveLength(1));
  await user.click(within(rows()[0]!).getByRole("checkbox"));
  await user.click(button("Free up space"));
  const dialog = within(await screen.findByRole("dialog", { name: "Free space" }));
  await dialog.findByText("Protected sessions");
  return { user, dialog, confirm: dialog.getByRole<HTMLButtonElement>("button", { name: "Remove raw telemetry" }), removals: () => calls.filter(({ path }) => path === "/api/storage/session-cleanup").map(({ body }) => body) };
}

test.each([
  ["with its recording", { candidateSessionIds: [1], fileCount: 1, reclaimableBytes: 4096 }],
  ["whose recording is already gone", { candidateSessionIds: [1] }],
])("cleaning up a session %s waits for confirmation", async (_, answer) => {
  const { user, dialog, confirm, removals } = await openCleanup(preview(answer));
  expect(dialog.getByText("Removes .bin recording files to free disk space. Session and lap details remain, and favorite sessions and laps are protected.")).toBeDefined();
  expect(removals()).toEqual([]);
  await user.click(confirm);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(removals()).toEqual([{ mode: "selected", sessionIds: [1] }]);
});

test("a cancelled cleanup removes nothing", async () => {
  const { user, dialog, removals } = await openCleanup(preview({ candidateSessionIds: [1] }));
  await user.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(removals()).toEqual([]);
});

test("cleanup of protected sessions only cannot be confirmed", async () => {
  const { confirm } = await openCleanup(preview({ protectedSessionIds: [1] }));
  expect(confirm.disabled).toBe(true);
});

async function openLaps(extra: Parameters<typeof lapMeta>[2][], routes: Parameters<typeof answerRequests>[0] = {}) {
  const calls = answerRequests({ ...sessionRoutes([sessionMeta(1, { lapCount: extra.length })], extra.map((lap, index) => lapMeta(101 + index, 1, { lapNumber: index + 1, sectorTimes: [30, 30, 30], ...lap }))), ...routes });
  const page = await openSessions("/fm23/sessions");
  await waitFor(() => expect(rows()).toHaveLength(1));
  await page.user.click(rows()[0]!);
  const lapRows = () => within(document.querySelector<HTMLElement>("[data-session-laps]")!).getAllByRole("row").slice(1);
  return { ...page, calls, lapRows };
}

test("laps sort by keyboard, and two chosen laps open in Compare", async () => {
  const { user, router, lapRows } = await openLaps([{}, {}]);
  const numbers = () => lapRows().map((row) => within(row).getAllByRole("cell")[1]!.textContent);
  expect(screen.queryByRole("columnheader", { name: "Tires" })).toBeNull();
  expect(screen.getByRole("columnheader", { name: "S3" })).toBeDefined();
  const before = numbers();
  within(screen.getByRole("columnheader", { name: "Lap" })).getByRole("button").focus();
  await user.keyboard("{Enter}");
  expect(numbers()).toEqual(before.toReversed());
  expect(screen.getByRole("columnheader", { name: "Lap" }).getAttribute("aria-sort")).toBe("descending");
  for (const row of lapRows()) await user.click(within(row).getByRole("checkbox"));
  await user.click(button("Compare laps"));
  expect(router.state.location).toMatchObject({ pathname: "/fm23/compare", search: { track: "2", carA: "1", carB: "1", lapA: 102, lapB: 101 } });
});

test("laps show the tyre compound the game recorded and open their replay", async () => {
  const { user, address, lapRows } = await openLaps([{ tyreCompound: "soft" }]);
  expect(screen.getByRole("columnheader", { name: "Tires" })).toBeDefined();
  expect(screen.getByRole("cell", { name: "Soft" })).toBeDefined();
  await user.click(within(lapRows()[0]!).getByRole("button", { name: "Replay" }));
  expect(address()).toBe("/fm23/sessions/1/replay/101");
});

test("the race timeline and the lap rows show one penalty for each lap, with its lap and the sum of what was added", async () => {
  const penalty = (sequence: number, lapNumber: number, penaltyType: string, amount: object) => ({ sequence, eventType: "penalty", lapNumber, service: "unknown", source: { channel: "screen.penalty", penaltyType, penaltyTime: 0, ...amount } });
  const distance = { penaltyDistance: 0.25, penaltyDistanceUnit: "mi" };
  const { lapRows } = await openLaps([{}, {}, {}, { lapNumber: 9 }], { "GET /api/sessions/1/result": {
    sessionType: "race", classification: "finished", finishingPosition: 23, qualifyingPosition: null,
    events: [
      penalty(1, 0, "time", { penaltyTime: 0.5 }), penalty(2, 0, "time", { penaltyTime: 2 }), penalty(3, 1, "time", { penaltyTime: 0.25 }),
      penalty(4, 2, "distance", distance), penalty(5, 2, "distance", distance), penalty(6, 3, "drive-through", {}), penalty(7, 3, "drive-through", {}),
    ],
  } });
  await screen.findByText("+2.5s");
  expect(screen.getAllByRole("img", { name: /^Penalty/ }).map((mark) => mark.parentElement!.textContent)).toEqual([
    "Penalty+2.5sLap 0", "Penalty+0.25sLap 1", "Penalty+0.5 miLap 2", "PenaltyLap 3", "PenaltyLap 3",
  ]);
  const column = screen.getAllByRole("columnheader").findIndex((header) => header.textContent === "Penalty");
  expect(lapRows().map((lapRow) => within(lapRow).getAllByRole("cell")[column]!.textContent)).toEqual(["+0.25s", "+0.5 mi", "Drive-through, Drive-through", "–"]);
});

test("the open laps of an event show their penalties too", async () => {
  localStorage.setItem("raceiq:sessions-view", "events");
  answerRequests({ ...sessionRoutes([sessionMeta(1)], [lapMeta(101, 1, { lapNumber: 1 })]), "GET /api/sessions/1/result": {
    sessionType: "race", classification: "finished", finishingPosition: 23, qualifyingPosition: null,
    events: [{ sequence: 1, eventType: "penalty", lapNumber: 1, service: "unknown", source: { penaltyType: "time", penaltyTime: 2.5 } }],
  } });
  await openSessions("/fm23/sessions?open=1");
  expect((await screen.findByRole("img", { name: /^Penalty/ })).parentElement!.textContent).toBe("Penalty+2.5sLap 1");
  expect(screen.getByRole("columnheader", { name: "Penalty" })).toBeDefined();
  expect(screen.getByRole("cell", { name: "+2.5s" })).toBeDefined();
});

test("the menu of a lap rechecks its validity and reloads the laps", async () => {
  const { user, calls, lapRows } = await openLaps([{}], { "POST /api/laps/101/recheck": { id: 101, valid: false } });
  const reads = () => calls.filter(({ path }) => path === "/api/laps").length;
  const before = reads();
  fireEvent.contextMenu(lapRows()[0]!);
  await user.click(button("Recheck validity"));
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  expect(calls.filter(({ path }) => path === "/api/laps/101/recheck").map(({ method }) => method)).toEqual(["POST"]);
  expect(screen.queryByRole("button", { name: "Recheck validity" })).toBeNull();
});

test("a stage's checkbox selects the attempt that is open, not the fastest one", async () => {
  localStorage.clear();
  const sessions = [
    sessionMeta(1, { sessionType: "practice-1", createdAt: "2026-12-01T18:00:00Z" }),
    sessionMeta(2, { sessionType: "warmup", createdAt: "2026-12-01T18:10:00Z" }),
  ];
  const calls = answerRequests({
    ...sessionRoutes(sessions, [lapMeta(101, 1, { lapTime: 80, createdAt: sessions[0]!.createdAt }), lapMeta(102, 2, { lapTime: 95, createdAt: sessions[1]!.createdAt })]),
    "POST /api/sessions/bulk-delete": { deleted: 1 },
  });
  const { user } = await openSessions("/fm23/sessions?open=2");
  await waitFor(() => expect(panels()).toBe(1));
  await user.click(within(stage(1, "practice")).getByRole("checkbox"));
  await user.click(button("Delete"));
  await user.click(screen.getAllByRole("button", { name: /delete/i }).at(-1)!);
  await waitFor(() => expect(calls.find(({ path }) => path === "/api/sessions/bulk-delete")?.body).toEqual({ ids: [2] }));
});
