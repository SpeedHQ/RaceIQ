import { act, answerRequests, renderWithQueries, screen, testQueryClient, waitFor, within } from "@raceiq/test-dom";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { uiStore } from "@raceiq/client-platform/stores/ui";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { useState } from "react";
import { CompareInputsReport } from "../../src/components/comparison/CompareInputsReport";
import { useInputsReport } from "../../src/components/comparison/compare-ai-hooks";

afterEach(() => { mock.restore(); });

const RUN = "Compare both laps with AI";
const PATH = "/api/laps/7/compare/8/inputs-analyse";
const report = {
  verdict: "Lap A is faster in the middle.",
  segments: [
    { name: "T3", type: "corner", deltaSeconds: 0.164, throttle: "Later.", brake: "Earlier.", steering: "Two inputs.", action: "Brake later.", severity: "major" },
    { name: "Back straight", throttle: "The same.", brake: "None.", steering: "Straight.", severity: "minor" },
  ],
  coaching: [{ tip: "Brake later into T3", detail: "The largest loss." }],
};
const saved = { analysis: report, cached: true };
const shownReport = () => screen.findByRole("region", { name: "AI comparison" });

function Pair() {
  const [lapBId, setLapBId] = useState(8);
  return <>
    <button type="button" onClick={() => setLapBId(9)}>Next pair</button>
    <CompareInputsReport report={useInputsReport(7, lapBId)} />
  </>;
}

const PROVIDER = { aiProvider: "openai", aiModel: "fixture", openaiApiKeySet: true };

function openPair(run: () => unknown, { settings = PROVIDER, cached = { analysis: null, cached: false } }: { settings?: object; cached?: object } = {}) {
  const calls = answerRequests({
    [`GET ${PATH}/status`]: { status: "none" },
    [`POST ${PATH}`]: ({ search }: { search: URLSearchParams }) => (search.has("cacheOnly") ? cached : run()),
    [`DELETE ${PATH}`]: { ok: true },
    "GET /api/laps/7/compare/9/inputs-analyse/status": { status: "none" },
    "POST /api/laps/7/compare/9/inputs-analyse": { analysis: null, cached: false },
  } as never);
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.settings, { ...DEFAULT_DISPLAY_SETTINGS, ...settings } as typeof DEFAULT_DISPLAY_SETTINGS);
  const { user } = renderWithQueries(<Pair />, queryClient);
  return { user, calls, runs: () => calls.filter((call) => call.path === PATH && call.method === "POST" && !call.search.has("cacheOnly")) };
}

test("a comparison report shows that it runs, offers to retry after a failure, and then takes the place of the button", async () => {
  const first = Promise.withResolvers<Response>();
  let runs = 0;
  const { user } = openPair(() => (runs++ === 0 ? first.promise : { analysis: report, cached: false }));
  await user.click(await screen.findByRole("button", { name: RUN }));
  expect(await screen.findByText("Comparing inputs…", { ignore: "[aria-hidden]" })).toBeDefined();
  first.resolve(Response.json({ error: "Report unavailable" }, { status: 503 }));
  expect((await screen.findByRole("alert")).textContent).toContain("Report unavailable");
  await user.click(screen.getByRole("button", { name: "Retry" }));
  expect(within(await shownReport()).getByText("Lap A is faster in the middle.")).toBeDefined();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: RUN })).toBeNull();
  expect(screen.queryByText("Comparing inputs…")).toBeNull();
});

test("a report that finishes after the pair changed is not shown for the new pair", async () => {
  const answer = Promise.withResolvers<Response>();
  const { user, runs } = openPair(() => answer.promise);
  await user.click(await screen.findByRole("button", { name: RUN }));
  await waitFor(() => expect(runs()).toHaveLength(1));
  await user.click(screen.getByRole("button", { name: "Next pair" }));
  await act(async () => {
    answer.resolve(Response.json({ analysis: report, cached: false }));
    await answer.promise;
  });
  expect(screen.getByRole("button", { name: RUN })).toBeDefined();
  expect(screen.queryByRole("region", { name: "AI comparison" })).toBeNull();
});

test("without an AI provider the comparison button opens the AI settings and starts nothing", async () => {
  const { user, runs } = openPair(() => null, { settings: {} });
  await user.click(await screen.findByRole("button", { name: RUN }));
  expect(uiStore.get()).toMatchObject({ settingsOpen: true, settingsSection: "ai" });
  expect(runs()).toEqual([]);
  uiStore.actions.closeSettings();
});

test("a saved report shows without a run and leaves out the parts it does not have", async () => {
  const { runs } = openPair(() => null, { cached: saved });
  const section = within(await shownReport());
  expect(document.activeElement).toBe(document.body);
  const corner = section.getByRole("article", { name: "T3" });
  expect(corner.textContent).toContain("+0.16");
  expect(within(corner).getAllByRole("term").map((term) => term.textContent)).toEqual(["Throttle", "Brake", "Steering"]);
  expect(within(corner).getByText("Brake later.")).toBeDefined();
  const straight = section.getByRole("article", { name: "Back straight" });
  expect(straight.textContent).toBe("Back straightThrottleThe same.BrakeNone.SteeringStraight.");
  const coaching = within(section.getByRole("region", { name: "Coaching for lap A" }));
  expect(coaching.getByText("Lap B is the target.")).toBeDefined();
  expect(coaching.getByText("Brake later into T3")).toBeDefined();
  expect(runs()).toEqual([]);
});

test("the report of one pair goes away when another pair is chosen", async () => {
  const { user } = openPair(() => null, { cached: saved });
  await shownReport();
  await user.click(screen.getByRole("button", { name: "Next pair" }));
  expect(screen.queryByRole("region", { name: "AI comparison" })).toBeNull();
  expect(await screen.findByRole("button", { name: RUN })).toBeDefined();
});

test("a failed regeneration keeps the report and offers to retry", async () => {
  const { user, runs } = openPair(() => Response.json({ error: "Report unavailable" }, { status: 503 }), { cached: saved });
  await shownReport();
  await user.click(screen.getByRole("button", { name: "Regenerate" }));
  expect((await screen.findByRole("alert")).textContent).toContain("Report unavailable");
  expect(screen.getByRole("article", { name: "T3" })).toBeDefined();
  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(runs().map((call) => call.search.get("regenerate"))).toEqual(["true", "true"]));
});

test("deleting the report asks first, then brings the button back", async () => {
  spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  const { user, calls } = openPair(() => null, { cached: saved });
  await shownReport();
  const deletions = () => calls.filter((call) => call.method === "DELETE").map((call) => call.path);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(deletions()).toEqual([]);
  await user.click(screen.getByRole("button", { name: "Delete" }));
  expect(await screen.findByRole("button", { name: RUN })).toBeDefined();
  expect(deletions()).toEqual([PATH]);
});
