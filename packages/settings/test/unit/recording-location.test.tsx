import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { featureFlags } from "@raceiq/shared/platform/runtime/feature-flags";
import { afterEach, expect, mock, test } from "bun:test";
import { OnboardingModal } from "../../ui/onboarding/OnboardingModal";
import { RecordingDirectoryControl } from "../../ui/settings/RecordingDirectoryControl";
import { RecordingLayoutMigration } from "../../ui/storage/RecordingLayoutMigration";
import { holdAnswers, renderAccessPage, replaceClipboard } from "../support/access-page";
import { savedSettings } from "../support/settings-page";

const CURRENT = "C:/RaceIQ/sessions";
const CHOSEN = "D:/Laps";
const STORAGE_STEP = featureFlags().liveSpotterEngineer ? 10 : 9;
const MOVE = "/api/storage/recording-directory";
const PICKER = "/api/storage/select-directory";

const layout = (status: "idle" | "partial" | "success", fileCount = 0) => ({
  directory: CURRENT, destinationDirectory: status === "idle" ? null : CURRENT, fileCount, sessionCount: fileCount,
  progress: { status, phase: null, done: 0, total: fileCount, migrated: 0, failed: status === "partial" ? 1 : 0, error: null },
});

function serveStorage({ migration = layout("idle"), picked = [] as (string | null)[], valid = true } = {}) {
  let organized = false;
  let directory = CURRENT;
  const saved = savedSettings();
  const calls = answerRequests({
    ...saved.routes,
    [`GET ${MOVE}`]: () => ({ directory, state: "idle", phase: null, completedFiles: 0, totalFiles: 0, code: null, error: null }),
    [`POST ${MOVE}`]: ({ body }) => { directory = String(body!.directory); return { operationId: "1", noOp: true }; },
    [`POST ${MOVE}/preflight`]: ({ body }) => valid ? { current: directory, destination: body!.directory, containsFiles: false } : Response.json({ code: "INVALID_DIRECTORY" }, { status: 400 }),
    [`POST ${PICKER}`]: () => ({ directory: picked.shift() ?? null }),
    "GET /api/storage/layout-migration": () => (organized ? layout("success") : migration),
    "POST /api/storage/layout-migration": () => { organized = true; return { accepted: true }; },
  });
  return { calls, sent: (path: string) => calls.filter((call) => call.method === "POST" && call.path === path).map(({ body }) => body) };
}

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const openWizard = (initialStep: number) => renderAccessPage(() => <OnboardingModal initialStep={initialStep} />);
const openStorage = async () => {
  const page = await openWizard(STORAGE_STEP);
  await screen.findByText(CURRENT);
  await waitFor(() => expect(button("Change folder").disabled).toBe(false));
  return page;
};

afterEach(() => { mock.restore(); });

test("finishing setup saves only that it is done and leaves the recording folder alone", async () => {
  const { calls } = serveStorage();
  const onComplete = mock(async () => {});
  const { user } = await renderAccessPage(() => <OnboardingModal initialStep={STORAGE_STEP + 1} onComplete={onComplete} />);
  await user.click(await screen.findByRole("button", { name: /^(Next|Finish)$/ }));
  await waitFor(() => expect(onComplete).toHaveBeenCalledTimes(1));
  expect(calls.filter(({ method }) => method !== "GET").map(({ path, body }) => [path, body])).toEqual([["/api/settings", { onboardingComplete: true }]]);
});

test("setup saves the chosen recording frequency", async () => {
  const { calls } = serveStorage();
  const { user } = await openStorage();
  expect(button("100 Hz").getAttribute("aria-pressed")).toBe("true");
  await user.click(button("50 Hz"));
  await waitFor(() => expect(button("50 Hz").getAttribute("aria-pressed")).toBe("true"));
  expect(calls.find(({ method }) => method === "PUT")?.body).toEqual({ recordingFrequencyHz: 50 });
});

test("setup cannot continue while a folder is chosen or moved, and moves it at once", async () => {
  const { sent } = serveStorage({ picked: [CHOSEN] });
  const pick = holdAnswers(PICKER);
  const { user } = await openStorage();
  const locked = () => [button("Back").disabled, button("Next").disabled];
  await user.click(button("Change folder"));
  expect(locked()).toEqual([true, true]);
  const move = holdAnswers(MOVE);
  pick();
  await waitFor(() => expect(sent(`${MOVE}/preflight`)).toHaveLength(1));
  expect(locked()).toEqual([true, true]);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.queryByRole("button", { name: "Use this folder" })).toBeNull();
  move();
  expect(await screen.findByText(CHOSEN)).toBeDefined();
  expect(sent(MOVE)).toEqual([{ directory: CHOSEN }]);
  await waitFor(() => expect(locked()).toEqual([false, false]));
});

test("closing the folder picker moves nothing", async () => {
  const { sent } = serveStorage({ picked: [null] });
  const { user } = await openStorage();
  await user.click(button("Change folder"));
  await waitFor(() => expect(sent(PICKER)).toHaveLength(1));
  await waitFor(() => expect(button("Next").disabled).toBe(false));
  expect(sent(`${MOVE}/preflight`)).toHaveLength(0);
  expect(sent(MOVE)).toHaveLength(0);
});

test("an unusable folder is reported and moves nothing", async () => {
  const { sent } = serveStorage({ picked: [CHOSEN], valid: false });
  const { user } = await openStorage();
  await user.click(button("Change folder"));
  expect((await screen.findByRole("alert")).textContent).toBe("Choose a valid folder.");
  expect(sent(MOVE)).toHaveLength(0);
  expect(button("Next").disabled).toBe(false);
});

test.each([["Welcome", 0, "Get Started"], ["Storage", STORAGE_STEP, "Next"]] as const)("%s: a half-finished organization blocks setup until the retry succeeds", async (_step, step, next) => {
  const { sent } = serveStorage({ migration: layout("partial", 1) });
  const { user } = await openWizard(step);
  await user.click(await screen.findByRole("button", { name: /^Retry/ }));
  const dialog = within(await screen.findByRole("dialog"));
  const nextButton = () => screen.getByRole<HTMLButtonElement>("button", { name: next, hidden: true });
  expect(nextButton().disabled).toBe(true);
  if (step > 0) expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back", hidden: true }).disabled).toBe(true);
  await user.click(dialog.getByRole("button", { name: /^Retry/ }));
  await waitFor(() => expect(nextButton().disabled).toBe(false));
  expect(sent("/api/storage/layout-migration")).toEqual([{ directory: CURRENT }]);
});

test("unorganized recordings block setup, also after the question is closed", async () => {
  serveStorage({ migration: layout("idle", 1) });
  const { user } = await openWizard(0);
  const started = () => screen.getByRole<HTMLButtonElement>("button", { name: "Get Started", hidden: true });
  await user.click(await screen.findByRole("button", { name: "Organize files" }));
  await screen.findByRole("dialog", { name: "Organize your recordings" });
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(started().disabled).toBe(true);
  await user.click(button("Organize files"));
  await user.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Organize files" }));
  await waitFor(() => expect(started().disabled).toBe(false));
});

test("the app asks to organize recordings only when there are any", async () => {
  serveStorage();
  const empty = await renderAccessPage(() => <RecordingLayoutMigration />);
  await waitFor(() => expect(empty.queryClient.getQueryData(queryKeys.recordingLayoutMigration)).toBeDefined());
  expect(screen.queryByRole("dialog")).toBeNull();
  empty.unmount();
  mock.restore();
  serveStorage({ migration: layout("idle", 1) });
  await renderAccessPage(() => <RecordingLayoutMigration />);
  expect(await screen.findByRole("dialog", { name: "Organize your recordings" })).toBeDefined();
});

test("the folder path is copied with or without clipboard access, and a failure is reported", async () => {
  serveStorage();
  const { user } = await renderAccessPage(() => <RecordingDirectoryControl inline />);
  await screen.findByText(CURRENT);
  const denied = () => Promise.reject(new Error("denied"));
  for (const browser of [{ writeText: async () => {} }, { copyCommand: true }, { writeText: denied, copyCommand: true }]) {
    const copied = replaceClipboard(browser);
    await user.click(button("Copy path"));
    await waitFor(() => expect(copied).toEqual([CURRENT]));
    expect(screen.queryByRole("alert")).toBeNull();
  }
  replaceClipboard({});
  await user.click(button("Copy path"));
  expect((await screen.findByRole("alert")).textContent).toBe("Could not copy the link. Select the address and copy it manually.");
});
