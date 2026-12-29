import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { m } from "@raceiq/client-platform/messages";
import { ChatsPage } from "../../src/components/ChatsPage";
import { renderPage, serverError } from "../support/app-page";

const lap = (id: number) => ({
  id, sessionId: 40, lapNumber: 3, lapTime: 92.5, isValid: true, carName: "GT3", trackName: "Monza", carId: "car-1", trackId: "track-1", gameId: "fm-2023",
  processing: { state: "ready" },
});
const at = { createdAt: "2026-09-21T12:00:00.000Z", updatedAt: "2026-09-21T12:00:00.000Z" };
const chats = [
  { threadId: "lap-7", type: "analyse", laps: [lap(7)], trackName: "Monza", ...at },
  { threadId: "compare-7-8", type: "compare", laps: [lap(7), lap(8)], trackName: "Monza", ...at },
  { threadId: "tune-session-5", type: "tune", laps: [], tune: { id: 5, seq: 1, name: "Wing test", carName: "GT3", gameId: "fm-2023" }, trackName: "Monza", ...at },
];

const open = () => renderPage(ChatsPage, { path: "/fm23/chats", gameId: "fm-2023" });

afterEach(() => mock.restore());

test("says it is loading, then that there are no chats", async () => {
  const { promise, resolve } = Promise.withResolvers<object>();
  answerRequests({ "GET /api/chats": () => promise });
  await open();
  expect(screen.getByText(m.common_loading())).toBeDefined();
  resolve({ chats: [] });
  expect(await screen.findByText(m.chats_empty_title())).toBeDefined();
  expect(screen.queryByText(m.common_loading())).toBeNull();
});

test("a failed list shows the error instead of an empty page", async () => {
  answerRequests({ "GET /api/chats": serverError });
  await open();
  expect(await screen.findByText("HTTP 500")).toBeDefined();
  expect(screen.queryByText(m.chats_empty_title())).toBeNull();
});

test("lists this game's chats and opens each one where it was held", async () => {
  const requests = answerRequests({ "GET /api/chats": () => ({ chats }) });
  const { router, user } = await open();
  expect(await screen.findByText("(3)")).toBeDefined();
  expect(requests.map(({ search }) => search.get("gameId"))).toEqual(["fm-2023"]);
  for (const [threadId, address] of [
    ["lap-7", { pathname: "/fm23/sessions/40/replay/7", search: { ai: 1 } }],
    ["compare-7-8", { pathname: "/fm23/compare", search: { track: "track-1", carA: "car-1", carB: "car-1", lapA: 7, lapB: 8, ai: 1 } }],
    ["tune-session-5", { pathname: "/fm23/experiments/5" }],
  ] as const) {
    await user.click(within(screen.getByTestId(`chat-row-${threadId}`)).getByTitle(m.chats_open()));
    await waitFor(() => expect(router.state.location).toMatchObject(address));
  }
});

test("a chat is deleted only after the driver confirms", async () => {
  const confirm = spyOn(window, "confirm").mockReturnValue(false);
  let listed = chats;
  const requests = answerRequests({
    "GET /api/chats": () => ({ chats: listed }),
    "DELETE /api/chats/lap-7": () => { listed = chats.slice(1); return { ok: true }; },
  });
  const deleted = () => requests.filter(({ method }) => method === "DELETE").length;
  const { user } = await open();
  const row = await screen.findByTestId("chat-row-lap-7");
  await user.click(within(row).getByTitle(m.chats_delete_title()));
  expect(confirm).toHaveBeenCalledWith(m.chats_delete_confirm());
  expect(deleted()).toBe(0);
  expect(screen.getByTestId("chat-row-lap-7")).toBeDefined();

  confirm.mockReturnValue(true);
  await user.click(within(row).getByTitle(m.chats_delete_title()));
  await waitFor(() => expect(screen.queryByTestId("chat-row-lap-7")).toBeNull());
  expect(deleted()).toBe(1);
  expect(screen.getByTestId("chat-row-compare-7-8")).toBeDefined();
});

test("a chat that could not be deleted stays and says why", async () => {
  spyOn(window, "confirm").mockReturnValue(true);
  answerRequests({ "GET /api/chats": () => ({ chats }), "DELETE /api/chats/lap-7": serverError });
  const { user } = await open();
  await user.click(within(await screen.findByTestId("chat-row-lap-7")).getByTitle(m.chats_delete_title()));
  expect(await screen.findByText("HTTP 500")).toBeDefined();
  expect(screen.getByTestId("chat-row-lap-7")).toBeDefined();
});
