import { fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, setSystemTime, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { RaceStrategiesPage } from "../../ui/RaceStrategiesPage";
import { fakeApi, pageRoutes, racePlan, renderRouted, restoreApi } from "../support/planner-ui";

const openedAt = new Date("2026-01-02T00:00:00.000Z");

afterEach(() => { restoreApi(); setSystemTime(); });

const SUGGESTED = "Save fuel behind the safety car";

async function openWithEdit(edit: { baseRevision: number; from: string; to: string }) {
  // The planner numbers draft revisions from the moment it opens.
  setSystemTime(openedAt);
  const plan = racePlan({ notes: edit.from });
  const { baseRevision, from, to } = edit;
  const output = { ok: true, editId: "edit-1", baseRevision, summary: "Add a fuel note.", changes: [{ path: "notes", from, to }], baselines: [] };
  const api = fakeApi(pageRoutes([plan], {
    "GET /api/race-plans/plan-1/chat": { messages: [
      { id: "u1", role: "user", parts: [{ type: "text", text: "Add a note about fuel" }] },
      { id: "a1", role: "assistant", parts: [{ type: "tool-update_plan_draft", toolCallId: "call-1", state: "output-available", input: {}, output }] },
    ] },
  }));
  const { queryClient } = renderRouted(<RaceStrategiesPage gameId={plan.gameId} />);
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible", chatModel: "fake", localEndpoint: "http://localhost:1/v1" });
  fireEvent.click(await screen.findByRole("button", { name: plan.name }));
  const card = await screen.findByTestId("strategist-edit");
  const notes = within(screen.getByTestId("race-strategy-planner")).getByLabelText<HTMLTextAreaElement>("Notes");
  const press = (name: string) => fireEvent.click(within(card).getByRole("button", { name }));
  return { api, card, notes, press };
}

test("S1 a strategist edit made for the shown draft applies once and can be undone and applied again without saving", async () => {
  const { api, card, notes, press } = await openWithEdit({ baseRevision: openedAt.getTime(), from: "Old note", to: SUGGESTED });
  await waitFor(() => expect(card.dataset.status).toBe("applied"));
  expect(notes.value).toBe(SUGGESTED);
  expect(notes.closest("[data-strategist-changed]")).not.toBeNull();
  expect(card.textContent).toContain("Add a fuel note.");
  press("Undo");
  expect(card.dataset.status).toBe("undone");
  expect(card.textContent).toContain("Undone.");
  expect(notes.value).toBe("Old note");
  press("Apply anyway");
  expect(card.dataset.status).toBe("applied");
  expect(notes.value).toBe(SUGGESTED);
  expect(api.calls.filter(({ route }) => /^(PUT|POST) \/api\/race-plans/.test(route))).toEqual([]);
});

test("S1 an edit suggested for an older draft is not applied until the driver asks for it", async () => {
  const { card, notes, press } = await openWithEdit({ baseRevision: openedAt.getTime() - 1, from: "Old note", to: SUGGESTED });
  await waitFor(() => expect(card.dataset.status).toBe("stale"));
  expect(card.textContent).toContain("Not applied: the plan changed after this was suggested.");
  expect(notes.value).toBe("Old note");
  press("Apply anyway");
  expect(card.dataset.status).toBe("applied");
  expect(notes.value).toBe(SUGGESTED);
});
