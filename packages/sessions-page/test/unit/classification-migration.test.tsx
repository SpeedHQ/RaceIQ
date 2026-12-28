import { act, answerRequests, renderWithQueries, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import type { ClassificationMigrationRecording, ClassificationMigrationStatus } from "@raceiq/shared/racing/laps/classification-migration";
import { ClassificationMigrationDock, ClassificationMigrationMaintenance } from "../../ui/classification-migration/ClassificationMigration";
import { classificationMigrationActions, classificationMigrationStore } from "../../ui/classification-migration/store";
import { withLabels } from "../support/sessions-page";

const attention: ClassificationMigrationStatus = { version: 1, revision: 10, status: "attention", total: 3, pending: 0, running: 0, completed: 2, limited: 0, failed: 1, aggregatesPending: false };
const missing: ClassificationMigrationRecording = { recordingId: "missing-source", sessionIds: [], state: "failed", reason: "missing_source", retryable: true };
const untouched = classificationMigrationStore.get();

beforeEach(() => { classificationMigrationStore.setState(() => untouched); });
afterEach(() => { mock.restore(); localStorage.clear(); });

const notice = () => screen.queryByRole("dialog", { name: "Historical lap classification" });

test("the notice waits for a dialog that goes first, reports its totals and stays closed", async () => {
  classificationMigrationActions.applyStatus(attention);
  const seen: boolean[] = [];
  const dock = (suppressed: boolean) => withLabels(<ClassificationMigrationDock suppressed={suppressed} onVisibilityChange={(visible) => seen.push(visible)} />);
  const { rerender, user } = renderWithQueries(dock(true));
  expect(notice()).toBeNull();
  rerender(dock(false));
  expect(notice()!.textContent).toContain("2 classified · 0 pending · 0 limited · 1 failed");
  await user.click(within(notice()!).getByRole("button", { name: "Close" }));
  expect(notice()).toBeNull();
  expect(seen).toEqual([false, true, false]);
});

test("the notice leaves the keyboard where the driver was, and Tab then reaches its Close button", async () => {
  const { user } = renderWithQueries(withLabels(<><button type="button">Replay</button><ClassificationMigrationDock /></>));
  const replay = screen.getByRole("button", { name: "Replay" });
  replay.focus();
  act(() => classificationMigrationActions.applyStatus(attention));
  await screen.findByRole("dialog", { name: "Historical lap classification" });
  await act(() => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); }));
  expect(document.activeElement).toBe(replay);
  const close = within(notice()!).getByRole("button", { name: "Close" });
  for (let presses = 0; presses < 4 && document.activeElement !== close; presses++) await user.tab();
  expect(document.activeElement).toBe(close);
  await user.keyboard("{Enter}");
  expect(notice()).toBeNull();
});

test("a failed refresh keeps the last known recordings, and Retry repairs one", async () => {
  let available = true;
  let status = attention;
  let recordings = [missing];
  const calls = answerRequests({
    "GET /api/sessions": [],
    "GET /api/sessions/classification-migration-status": () => (available ? status : Response.json({ error: "unavailable" }, { status: 503 })),
    "GET /api/sessions/classification-migration-recordings": () => ({ revision: status.revision, recordings, nextCursor: null }),
    "POST /api/sessions/classification-migration-retry": () => {
      recordings = [];
      status = { ...status, revision: 11, status: "complete", completed: 3, failed: 0 };
      return { recordingId: "missing-source", state: "pending" };
    },
  });
  const { user } = renderWithQueries(<ClassificationMigrationMaintenance />);
  expect(await screen.findByText("Source file missing")).toBeDefined();
  available = false;
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not refresh migration status. Last known status is shown.");
  expect(screen.getByText("Source file missing")).toBeDefined();
  available = true;
  await user.click(screen.getByRole("button", { name: "Refresh" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());

  screen.getByRole("button", { name: /^Retry / }).focus();
  await user.keyboard("{Enter}");
  await waitFor(() => expect(screen.queryByText("Source file missing")).toBeNull());
  expect(screen.queryByRole("button", { name: /^Retry / })).toBeNull();
  expect(calls.filter(({ method }) => method === "POST").map(({ body }) => body)).toEqual([{ recordingId: "missing-source" }]);
});
