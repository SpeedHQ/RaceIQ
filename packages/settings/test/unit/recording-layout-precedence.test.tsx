import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { RecordingLayoutMigration } from "../../ui/storage/RecordingLayoutMigration";
import { renderAccessPage } from "../support/access-page";
import { savedSettings } from "../support/settings-page";

afterEach(() => { mock.restore(); });

test("the question to organize recordings goes before other notices until the driver answers Later", async () => {
  answerRequests({
    ...savedSettings().routes,
    "GET /api/storage/layout-migration": () => ({
      directory: "C:/RaceIQ/sessions", destinationDirectory: null, fileCount: 2, sessionCount: 2,
      progress: { status: "idle", phase: null, done: 0, total: 0, migrated: 0, failed: 0, error: null },
    }),
  });
  const precedence = mock((_first: boolean) => {});
  const { user } = await renderAccessPage(() => <RecordingLayoutMigration onPrecedenceChange={precedence} />);
  await screen.findByRole("dialog", { name: "Organize your recordings" });
  expect(precedence.mock.calls.at(-1)).toEqual([true]);
  await user.click(screen.getByRole("button", { name: "Later" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(precedence.mock.calls.at(-1)).toEqual([false]);
});
