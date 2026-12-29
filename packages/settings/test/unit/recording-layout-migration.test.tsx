import { act, answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { afterEach, expect, mock, test } from "bun:test";
import type { ComponentProps } from "react";
import type { RecordingLayoutMigrationStatus } from "../../contracts";
import { RecordingLayoutMigration } from "../../ui/storage/RecordingLayoutMigration";
import { renderAccessPage } from "../support/access-page";
import { savedSettings } from "../support/settings-page";

const LAYOUT = "/api/storage/layout-migration";
const CURRENT = "C:/RaceIQ/sessions";
const CHOSEN = "D:/Laps";
const PICKED = "E:/Races";

type Progress = RecordingLayoutMigrationStatus["progress"];

function layout(progress: Partial<Progress> = {}, extra: Partial<RecordingLayoutMigrationStatus> = {}): RecordingLayoutMigrationStatus {
  return {
    directory: CURRENT, destinationDirectory: null, fileCount: 4, sessionCount: 2, ...extra,
    progress: { status: "idle", phase: null, done: 0, total: 0, migrated: 0, failed: 0, error: null, ...progress },
  };
}

/** Opens the migration with `first`; `report` shows the next answer of the server without waiting for the poll. */
async function openMigration(first: RecordingLayoutMigrationStatus, props: ComponentProps<typeof RecordingLayoutMigration> = {}, routes: Parameters<typeof answerRequests>[0] = {}) {
  const server = { layout: first };
  const calls = answerRequests({ ...savedSettings().routes, [`GET ${LAYOUT}`]: () => server.layout, ...routes });
  const page = await renderAccessPage(() => <RecordingLayoutMigration {...props} />);
  await waitFor(() => expect(page.queryClient.getQueryData(queryKeys.recordingLayoutMigration)).toEqual(first));
  const report = (next: RecordingLayoutMigrationStatus) => {
    server.layout = next;
    act(() => { page.queryClient.setQueryData(queryKeys.recordingLayoutMigration, next); });
  };
  return { ...page, server, report, started: () => calls.filter(({ method, path }) => method === "POST" && path === LAYOUT).map(({ body }) => body) };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const folder = () => screen.getByRole<HTMLInputElement>("textbox", { name: "Folder path" });

afterEach(() => mock.restore());

test("recordings move to a typed folder, and the driver closes the result", async () => {
  const dismissed = mock(() => {});
  const { user, server, report, started } = await openMigration(layout(), { onSuccessDismissed: dismissed }, {
    [`POST ${LAYOUT}`]: () => {
      server.layout = layout({ status: "running", phase: "organizing", done: 1, total: 4 }, { destinationDirectory: CHOSEN });
      return { accepted: true };
    },
  });
  await screen.findByRole("dialog", { name: "Organize your recordings" });
  expect(button("Organize files").disabled).toBe(false);
  await user.click(screen.getByRole("radio", { name: "Choose a new folder" }));
  await user.clear(folder());
  expect(button("Organize and move recordings").disabled).toBe(true);
  await user.type(folder(), CHOSEN);
  await user.click(button("Organize and move recordings"));

  await screen.findByRole("dialog", { name: "Organizing recordings…" });
  expect(started()).toEqual([{ directory: CHOSEN }]);
  expect(await screen.findByText("Processed 1 of 4 files")).toBeDefined();
  expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe("25%");
  expect(screen.getByText(CHOSEN)).toBeDefined();
  expect(screen.queryByRole("button", { name: "Later" })).toBeNull();

  report(layout({ status: "running", phase: "relocating", done: 4, total: 4 }, { destinationDirectory: CHOSEN }));
  expect(await screen.findByText("Copying files")).toBeDefined();
  report(layout({ status: "success", migrated: 4 }, { directory: CHOSEN, destinationDirectory: CHOSEN, fileCount: 0 }));
  await screen.findByRole("dialog", { name: "Recordings organized" });
  expect(screen.getByText("Organized 4 files.")).toBeDefined();
  await user.click(button("Close"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(dismissed).toHaveBeenCalledTimes(1);
});

test("organizing waits for the active session before it counts files", async () => {
  await openMigration(layout({ status: "running", phase: "waiting-for-session", total: 4 }));
  expect(await screen.findByText("Waiting for active session to stop…")).toBeDefined();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

test("a result from before the app opened is not announced again", async () => {
  await openMigration(layout({ status: "success", migrated: 4 }, { fileCount: 0 }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test.each([
  ["INVALID_DIRECTORY", "Choose a valid folder."],
  ["DESTINATION_CONFLICT", "A recording with the same name already exists in the destination. No files were overwritten; choose another folder."],
  ["MIGRATION_ACTIVE", "Another storage operation is running. Wait for it to finish, then retry."],
  ["MOVE_ACTIVE", "Another storage operation is running. Wait for it to finish, then retry."],
  ["IMPORT_ACTIVE", "Another storage operation is running. Wait for it to finish, then retry."],
  ["RECORDING_ACTIVE", "Another storage operation is running. Wait for it to finish, then retry."],
  ["LAYOUT_MIGRATION_PENDING", "Recording layout recovery is pending. Finish or retry that organization before changing folders."],
  ["SOMETHING_ELSE", "Organization could not start. Retry."],
])("a start refused with %s says what to do", async (code, message) => {
  const { user } = await openMigration(layout(), {}, { [`POST ${LAYOUT}`]: () => Response.json({ code }, { status: 409 }) });
  await screen.findByRole("dialog");
  await user.click(button("Organize files"));
  expect((await screen.findByRole("alert")).textContent).toBe(message);
  expect(button("Retry organization").disabled).toBe(false);
});

test("a partly finished move keeps its destination when it is retried", async () => {
  const { user, started } = await openMigration(layout({ status: "partial", migrated: 3, failed: 1 }, { destinationDirectory: CHOSEN }), {}, { [`POST ${LAYOUT}`]: () => ({ accepted: true }) });
  await screen.findByRole("dialog");
  expect(screen.getByRole("alert").textContent).toBe("Organized 3 files; 1 failed. Retry to continue.");
  expect([folder().value, folder().disabled]).toEqual([CHOSEN, true]);
  expect(screen.queryByRole("button", { name: "Browse…" })).toBeNull();
  await user.click(button("Retry organization"));
  await waitFor(() => expect(started()).toEqual([{ directory: CHOSEN }]));
});

test("a folder can be picked, and a picker that does not open still allows typing", async () => {
  let picks = 0;
  const { user } = await openMigration(layout(), {}, {
    "POST /api/storage/select-directory": () => ++picks === 1 ? Response.json({ error: "no picker" }, { status: 500 }) : { directory: PICKED },
  });
  await screen.findByRole("dialog");
  await user.click(screen.getByRole("radio", { name: "Choose a new folder" }));
  await user.click(button("Browse…"));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not open the folder picker. You can still enter a folder path.");
  expect(folder().value).toBe(CURRENT);
  await user.click(button("Browse…"));
  await waitFor(() => expect(folder().value).toBe(PICKED));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("the settings section offers the work it found and hides when there is none", async () => {
  const { user, report } = await openMigration(layout(), { compact: true });
  expect(await screen.findByText("4 older files from 2 sessions need organization")).toBeDefined();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(button("Organize files"));
  await screen.findByRole("dialog", { name: "Organize your recordings" });
  await user.click(button("Later"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

  report(layout({ status: "running", phase: "organizing", done: 2, total: 4 }));
  expect(await screen.findByText("Processed 2 of 4 files")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Organize files" })).toBeNull();
  report(layout({ status: "success", migrated: 4 }, { fileCount: 0 }));
  expect(await screen.findByText("Organized 4 files.")).toBeDefined();
  report(layout({}, { fileCount: 0, sessionCount: 0 }));
  await waitFor(() => expect(screen.queryByText("Organize your recordings")).toBeNull());
});

test("the settings section reports a failed check, and Refresh repeats it", async () => {
  let working = false;
  answerRequests({ ...savedSettings().routes, [`GET ${LAYOUT}`]: () => working ? layout() : Response.json({ error: "down" }, { status: 503 }) });
  const { user } = await renderAccessPage(() => <RecordingLayoutMigration compact />);
  expect((await screen.findByRole("alert")).textContent).toBe("Could not check recording layout. Refresh to try again.");
  working = true;
  await user.click(button("Refresh"));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(button("Organize files")).toBeDefined();
});
