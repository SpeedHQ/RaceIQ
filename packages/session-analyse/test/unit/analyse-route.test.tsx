import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import type { IRacingIncidentReport } from "@raceiq/shared/racing/sessions/iracing-incidents";
import { m } from "@raceiq/client-platform/messages";
import { lapMeta, openReview, sessionRoutes } from "../support/review-page";

afterEach(() => { mock.restore(); });

const INVALID = { isValid: false, invalidReason: "track limits" };
const alignedReads = (calls: ReturnType<typeof answerRequests>) => calls.filter(({ path }) => path === "/api/laps/aligned-telemetry");
const analyseLinks = () => within(screen.getByRole("navigation", { name: "Analyse" })).getAllByRole("link");
const currentLinks = () => analyseLinks().filter((link) => link.getAttribute("aria-current") === "page").map((link) => link.textContent);

test.each([
  ["session=-1", "Session selection must contain only a positive session ID."],
  ["session=1&lap=2", "Session selection must contain only a positive session ID."],
  ["session=1&laps=1,1&primary=1", "Session selection must provide 1–10 unique laps and a primary lap included in them."],
  ["session=1&laps=1,2,3,4,5,6,7,8,9,10,11&primary=1", "Session selection must provide 1–10 unique laps and a primary lap included in them."],
  ["session=1&laps=1,2&primary=3", "Session selection must provide 1–10 unique laps and a primary lap included in them."],
  ["session=1&laps=bad&primary=1", "Session selection must provide 1–10 unique laps and a primary lap included in them."],
])("the selection %s is refused with its reason", async (search, reason) => {
  await openReview(`/acc/sessions/analyse?${search}`);
  expect(screen.getByRole("heading", { name: "Invalid Analyse selection" })).toBeDefined();
  expect(screen.getByRole("alert").textContent).toBe(reason);
});

test("a missing session says so and leads back to the sessions", async () => {
  answerRequests(sessionRoutes([]));
  const { user, location } = await openReview("/acc/sessions/999/analyse/debrief");
  expect((await screen.findByRole("alert")).textContent).toBe("Session not found.");
  await user.click(screen.getByRole("button", { name: "Back to Sessions" }));
  expect(location().pathname).toBe("/acc/sessions");
});

test("a session with only invalid laps says so and loads no telemetry", async () => {
  const calls = answerRequests(sessionRoutes([lapMeta(101, INVALID), lapMeta(102, INVALID)]));
  const { location } = await openReview("/ac-evo/sessions/7/analyse/debrief", {}, "ac-evo");
  expect(await screen.findByText("No valid laps are available for review.")).toBeDefined();
  expect(screen.getByRole("button", { name: "Back to Sessions" })).toBeDefined();
  expect(screen.queryByRole("navigation", { name: "Analyse" })).toBeNull();
  expect(alignedReads(calls)).toEqual([]);
  expect(location().search).not.toHaveProperty("laps", expect.anything());
});

test("invalid laps open when asked for, stay marked and can become the primary lap", async () => {
  const calls = answerRequests(sessionRoutes([lapMeta(101, INVALID), lapMeta(102, INVALID)]));
  const { user, location } = await openReview("/ac-evo/sessions/7/analyse/track?laps=%22101,102%22&primary=101", {}, "ac-evo");
  const picker = await screen.findByRole("button", { name: /^Laps: 2 · Primary: Lap 1/ });
  expect(picker.textContent).toContain("Invalid");
  expect(alignedReads(calls).map(({ body }) => body)).toEqual([{ ids: [101, 102], step: 1 }]);

  await user.click(picker);
  const dialog = within(await screen.findByRole("dialog", { name: "Choose laps to analyse" }));
  expect(dialog.getAllByRole("checkbox").every((box) => (box as HTMLInputElement).checked)).toBe(true);
  expect(dialog.getAllByText("Invalid")).toHaveLength(2);
  await user.click(dialog.getByRole("radio", { name: "Primary Lap 2" }));
  await user.click(dialog.getByRole("button", { name: "Apply" }));
  expect(location().search).toMatchObject({ laps: "101,102", primary: 102 });
  await user.click(await screen.findByRole("button", { name: "Replay lap 2" }));
  expect(location().pathname).toBe("/ac-evo/sessions/7/replay/102");
});

test("cancelling the lap choice changes nothing, applying it puts the laps and primary in the address", async () => {
  answerRequests(sessionRoutes([lapMeta(101), lapMeta(102), lapMeta(103)]));
  const page = await openReview("/acc/sessions/7/analyse/track");
  await waitFor(() => expect(page.location().search).toMatchObject({ laps: "101,102,103", primary: 101 }));
  const before = page.location().href;
  const openDialog = async () => {
    await page.user.click(screen.getByRole("button", { name: /^Laps: \d+ · Primary: Lap / }));
    return within(await screen.findByRole("dialog", { name: "Choose laps to analyse" }));
  };
  const cancelled = await openDialog();
  await page.user.click(cancelled.getByRole("checkbox", { name: "Display Lap 1" }));
  await page.user.click(cancelled.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(page.location().href).toBe(before);

  const dialog = await openDialog();
  for (const box of dialog.getAllByRole("checkbox")) {
    expect((box as HTMLInputElement).checked).toBe(true);
    await page.user.click(box);
  }
  expect((dialog.getByRole("button", { name: "Apply" }) as HTMLButtonElement).disabled).toBe(true);
  await page.user.click(dialog.getByRole("checkbox", { name: "Display Lap 1" }));
  await page.user.click(dialog.getByRole("radio", { name: "Primary Lap 2" }));
  await page.user.click(dialog.getByRole("button", { name: "Apply" }));
  expect(page.location().search).toMatchObject({ laps: "101,102", primary: 102 });
  expect(screen.getByRole("button", { name: /^Laps: / }).textContent).toBe("Laps: 2 · Primary: Lap 2");

  const applied = page.location().href;
  page.unmount();
  const reloaded = await openReview(applied);
  expect((await screen.findByRole("button", { name: /^Laps: / })).textContent).toBe("Laps: 2 · Primary: Lap 2");
  expect(reloaded.location().href).toBe(applied);
});

test("only the Analyse view carries the chosen laps", async () => {
  answerRequests(sessionRoutes([lapMeta(101)]));
  const { location, user } = await openReview("/acc/sessions/7/analyse/debrief");
  await screen.findByRole("navigation", { name: "Analyse" });
  const at = () => { const { pathname, search } = location(); return [pathname.split("/").at(-1), (search as { laps?: string }).laps, currentLinks()]; };
  expect(analyseLinks().map((link) => link.textContent)).toEqual(["Debrief", "Coaching", "Consistency", "Analyse"]);
  expect(at()).toEqual(["debrief", undefined, ["Debrief"]]);
  await user.click(screen.getByRole("link", { name: "Analyse" }));
  await user.click(within(await screen.findByRole("dialog", { name: "Choose laps to analyse" })).getByRole("button", { name: "Analyse" }));
  await waitFor(() => expect(at()).toEqual(["track", "101", ["Analyse"]]));
  for (const [name, path] of [["Consistency", "time-loss"], ["Coaching", "coaching"], ["Debrief", "debrief"]] as const) {
    await user.click(screen.getByRole("link", { name }));
    await waitFor(() => expect(at()).toEqual([path, undefined, [name]]));
  }
  await user.click(screen.getByRole("button", { name: "Back to Sessions" }));
  expect(location().pathname).toBe("/acc/sessions");
});

test("the AI chat opens about the focus lap and gives the focus back however it closes", async () => {
  answerRequests(sessionRoutes([lapMeta(101)]));
  const { user } = await openReview("/acc/sessions/7/analyse/debrief");
  const button = await screen.findByRole("button", { name: "AI chat" });
  expect(button.getAttribute("aria-expanded")).toBe("false");

  await user.click(button);
  const panel = screen.getByRole("complementary", { name: "AI chat" });
  expect(await within(panel).findByText("Chat about lap 101, Fixture Ring, Fixture car")).toBeDefined();
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(panel);

  await user.keyboard("{Escape}");
  expect(screen.queryByRole("complementary", { name: "AI chat" })).toBeNull();
  expect(document.activeElement).toBe(button);

  await user.click(button);
  expect(within(screen.getByRole("complementary", { name: "AI chat" })).queryByRole("button", { name: /close/i })).toBeNull();
  await user.click(button);
  expect(screen.queryByRole("complementary", { name: "AI chat" })).toBeNull();
  expect(document.activeElement).toBe(button);
});

test("resizing the AI chat saves the width the single lap view uses", async () => {
  const calls = answerRequests(sessionRoutes([lapMeta(101)], { "PUT /api/settings/panel-layouts/replay-panel-width": {} }));
  const { user } = await openReview("/acc/sessions/7/analyse/debrief");
  await user.click(await screen.findByRole("button", { name: "AI chat" }));
  Object.defineProperty(document.querySelector("[data-session-review]"), "clientWidth", { value: 1400 });
  screen.getByRole("separator").focus();
  await user.keyboard("{ArrowLeft}");
  await waitFor(() => expect(calls.find(({ method }) => method === "PUT")?.body.widths).toEqual({ "replay-ai-panel": 396 }));
});

const incidents: IRacingIncidentReport = {
  sessionId: 7, coverage: { scope: "recorded-laps", totalLaps: 1, lapsWithCapture: 1, incidentStatus: "available", surfaceStatus: "available", reasons: [] },
  observedIncidentPoints: 4, offTrackSpans: 1, observedOffTrackSeconds: 2, longestCleanLapStreak: 1, laps: [], events: [],
};

test.each([
  ["without a valid lap", INVALID, ""],
  ["when the chosen lap is missing", {}, "?laps=%22999%22&primary=999"],
])("an iRacing session %s still reports its incidents", async (_, lap, search) => {
  answerRequests(sessionRoutes([lapMeta(101, lap)], { "GET /api/iracing/sessions/7/incidents": incidents }));
  await openReview(`/iracing/sessions/7/analyse/debrief${search}`, {}, "iracing");
  const report = within(await screen.findByRole("region", { name: "Incident report" }));
  expect((await report.findByText("Observed incident points")).nextElementSibling?.textContent).toBe("4");
});

test("iRacing sessions offer no coaching view", async () => {
  answerRequests(sessionRoutes([lapMeta(101)]));
  await openReview("/iracing/sessions/7/analyse/track", {}, "iracing");
  await screen.findByRole("navigation", { name: "Analyse" });
  expect(analyseLinks().map((link) => link.textContent)).toEqual(["Debrief", "Consistency", "Analyse"]);
  expect(screen.queryByRole("region", { name: "Incident report" })).toBeNull();
});
