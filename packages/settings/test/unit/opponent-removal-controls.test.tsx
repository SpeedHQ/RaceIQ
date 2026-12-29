import { act, answerRequests, screen, userEvent, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { OpponentRemovalControls } from "../../ui/settings/OpponentRemovalControls";
import { renderSettings } from "../support/settings-page";

const IDLE = { status: "idle", done: 0, total: 0, freedBytes: 0, removedSessionIds: [] as number[], cleanupPendingSessionIds: [], skipped: [], failed: [], error: null };
const session = (id: number, gameId = "lmu") => ({ id, gameId, createdAt: "2026-10-22 10:00:00", trackId: "bahrain", carId: "ferrari", processing: { state: "ready", stage: null, error: null } });
const TITLE = "Remove saved opponent data";
const CONFIRM = "Permanently remove opponent data";

const REMOVAL = "/api/storage/session-opponents";

afterEach(() => { mock.restore(); });

function previewOf(request: { sessionIds: number[] }, removedSessionIds: number[]) {
  const removed = removedSessionIds.includes(request.sessionIds[0]!);
  const removable = removed ? [] : request.sessionIds;
  return {
    request, candidateSessionIds: removable, rewriteSessionIds: removable, companionBytes: removed ? 0 : 2048,
    skipped: removed ? [{ sessionIds: request.sessionIds, reason: "already-removed" }] : [],
  };
}

function openRemoval() {
  let status = IDLE;
  const answer = Promise.withResolvers<void>();
  const calls = answerRequests({
    "GET /api/sessions": [session(1), session(2), session(3, "acc")],
    [`GET ${REMOVAL}`]: () => status,
    [`POST ${REMOVAL}/preview`]: ({ body }) => previewOf(body, status.removedSessionIds),
    [`POST ${REMOVAL}`]: async ({ body }) => {
      await answer.promise;
      status = { ...IDLE, status: "success", freedBytes: 2048, removedSessionIds: body.sessionIds };
      return Response.json(status, { status: 202 });
    },
  });
  const removals = () => calls.filter(({ method, path }) => method !== "GET" && !path.endsWith("/preview")).map(({ path, body }) => ({ path, body }));
  renderSettings(<OpponentRemovalControls />);
  return { removals, answer, user: userEvent.setup() };
}

const checkbox = (id: number) => screen.findByRole("checkbox", { name: new RegExp(`#${id}\\b`) });

test("the preview names the sessions and size, and closing it removes nothing", async () => {
  const { removals, user } = openRemoval();
  await user.click(await checkbox(1));
  expect(screen.queryByRole("checkbox", { name: /#3\b/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Preview removal" }));
  const dialog = await screen.findByRole("dialog", { name: TITLE });
  expect(dialog.textContent).toContain("#1");
  expect(dialog.textContent).toContain("Removable companion data:");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(removals()).toEqual([]);
});

test("confirming twice sends one removal for the previewed sessions, and removed data is not offered again", async () => {
  const { removals, answer, user } = openRemoval();
  await user.click(await checkbox(2));
  await user.click(await checkbox(1));
  await user.click(screen.getByRole("button", { name: "Preview removal" }));
  const dialog = await screen.findByRole("dialog", { name: TITLE });
  expect(dialog.textContent).toContain("#1, #2");
  expect(dialog.textContent).toContain("every lap");
  const confirm = within(dialog).getByRole("button", { name: CONFIRM });
  act(() => {
    confirm.click();
    confirm.click();
  });
  answer.resolve();
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(removals()).toEqual([{ path: REMOVAL, body: { sessionIds: [1, 2] } }]);
  await screen.findByText(/Removed from 2 sessions/);

  await user.click(await checkbox(2));
  await user.click(screen.getByRole("button", { name: "Preview removal" }));
  const again = await screen.findByRole("dialog", { name: TITLE });
  expect(again.textContent).toContain("Opponent data already removed");
  expect(within(again).getByRole<HTMLButtonElement>("button", { name: CONFIRM }).disabled).toBe(true);
});
