import { act, answerRequests, fireEvent, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import type { LapInsight } from "@raceiq/analysis-core/racing/analysis/laps/insights/types";
import type { LapCauseTrees } from "@raceiq/shared/racing/tuning/causes";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import { SessionDebriefRoute } from "../../ui/SessionDebrief";
import { lapMeta, openReview, sessionRecap, sessionRoutes } from "../support/review-page";

afterEach(() => { mock.restore(); });

const failed = () => Response.json({ error: "boom" }, { status: 500 });
const insight = (id: string, severity: LapInsight["severity"], timeLossS?: number): LapInsight =>
  ({ id, category: "driving", severity, label: `Finding ${id}`, detail: `Evidence ${id}`, frameIndices: [40], occurrencePackets: [40], timeLossS });
const ISSUES: TuneIssue[] = [
  { kind: "understeer", severity: "critical", corner: "T1", distanceFrac: 0.1, detail: "Understeer on entry" },
  { kind: "understeer", severity: "warn", corner: "T1", distanceFrac: 0.1, detail: "Understeer on exit" },
  { kind: "oversteer", severity: "warn", corner: "T5", distanceFrac: 0.6, detail: "Oversteer on mid" },
  { kind: "tyre-pressure", severity: "info", detail: "Pressures low all lap" },
];

const laps = [lapMeta(101), lapMeta(102), lapMeta(103), lapMeta(104, { isValid: false, invalidReason: "track limits" })];
const outline = { points: Array.from({ length: 11 }, (_, index) => ({ x: index * 10, z: index })) };

async function openDebrief(answers: Record<string, unknown> = {}) {
  const calls = answerRequests(sessionRoutes(laps, {
    "GET /api/laps/101/insights": { insights: [] },
    "GET /api/laps/101/issues": ISSUES,
    "GET /api/track-outline/2": outline,
    ...answers,
  }));
  const page = await openReview("/acc/sessions/7/analyse/debrief", { debrief: SessionDebriefRoute });
  const debrief = within(await screen.findByTestId("session-debrief"));
  return { ...page, calls, debrief };
}

const region = (name: string) => within(screen.getByRole("region", { name }));

test("the debrief shows the recorded session and sends the driver to the frame of a finding", async () => {
  const { debrief, user, location } = await openDebrief({
    "GET /api/laps/101/insights": { insights: [insight("note", "info"), insight("fault", "critical"), insight("small", "warning", 0.07), insight("large", "info", 0.18)] },
  });
  expect((await debrief.findByTestId("debrief-best-lap")).textContent).toBe("1:31.234");
  expect(debrief.getByText("3/4")).toBeDefined();
  expect(region("Where time went").getAllByRole("listitem").map((sector) => sector.textContent)).toEqual(["S130.100+0.100", "S230.200+0.200", "S330.300+0.300"]);
  const findings = within(await debrief.findByTestId("debrief-priorities")).getAllByRole("listitem");
  expect(findings.map((finding) => finding.textContent!.match(/Finding (.+)Evidence/)![1])).toEqual(["large", "small", "fault"]);
  await user.click(debrief.getByRole("link", { name: "View lap: Finding large" }));
  expect(location().href).toBe("/acc/sessions/7/replay/101?cursor=40");
});

test("missing recap values are stated, and a failed section recovers on its own", async () => {
  let failing = true;
  const { debrief, user, location } = await openDebrief({
    "GET /api/sessions/7/recap": sessionRecap({ lapsValid: 1, consistency: null, theoretical: null, sectors: null, sectorStarts: null }),
    "GET /api/laps/101/insights": () => (failing ? failed() : { insights: [] }),
  });
  expect(await debrief.findByText("Needs 3 valid laps")).toBeDefined();
  await debrief.findByTestId("debrief-track-map");
  expect(region("Where time went").queryAllByRole("listitem")).toHaveLength(0);
  const next = region("Work on next");
  expect((await next.findByRole("alert")).textContent).toContain("Could not load this section.");
  expect(debrief.getByTestId("debrief-best-lap")).toBeDefined();
  failing = false;
  await user.click(next.getByRole("button", { name: "Retry" }));
  expect(await next.findByText("No clear issues found on your best lap.")).toBeDefined();
  await user.click(next.getByRole("link"));
  expect(location().pathname).toBe("/acc/sessions/7/analyse/track");
});

test("a failed recap leaves the rest of the debrief in place", async () => {
  const { debrief } = await openDebrief({ "GET /api/sessions/7/recap": failed });
  expect((await debrief.findByRole("alert")).textContent).toContain("Could not load this section.");
  expect(within(debrief.getByTestId("debrief-issues")).getAllByRole("button")).toHaveLength(3);
});

test("a session without a valid lap time shows a dash", async () => {
  const { debrief } = await openDebrief({
    "GET /api/sessions/7/recap": sessionRecap({ lapsValid: 0, bestLapId: null, bestLapSec: null, theoretical: null, consistency: null, sectors: null, sectorStarts: null }),
  });
  expect((await debrief.findByTestId("debrief-best-lap")).textContent).toBe("—");
  expect(region("Work on next").getByText("No valid laps are available for review.")).toBeDefined();
});

test("a failed issues request recovers, and only issues with a place get a pin", async () => {
  let failing = true;
  const { debrief, user } = await openDebrief({ "GET /api/laps/101/issues": () => (failing ? failed() : ISSUES) });
  const issues = within(debrief.getByTestId("debrief-issues"));
  await issues.findByRole("alert");
  failing = false;
  await user.click(issues.getByRole("button", { name: "Retry" }));
  await issues.findByText("Pressures low all lap");
  expect(issues.getAllByRole("button").map((pin) => pin.getAttribute("aria-label"))).toEqual(["T1: Understeer on entry", "T1: Understeer on exit", "T5: Oversteer on mid"]);
});

test("one issue is pinned at a time, also when two share a corner", async () => {
  const { debrief, user } = await openDebrief();
  const issues = within(debrief.getByTestId("debrief-issues"));
  const pinned = () => issues.queryAllByRole("button", { pressed: true }).map((pin) => pin.getAttribute("aria-label"));
  const pin = (name: string) => user.click(issues.getByRole("button", { name }));
  await issues.findByRole("button", { name: "T1: Understeer on entry" });
  await pin("T1: Understeer on entry");
  expect(pinned()).toEqual(["T1: Understeer on entry"]);
  await pin("T1: Understeer on exit");
  expect(pinned()).toEqual(["T1: Understeer on exit"]);
  await pin("T1: Understeer on exit");
  expect(pinned()).toEqual([]);
});

test("a pinned issue and a lap-wide issue open their causes without a way to change the setup", async () => {
  const issues = ISSUES.map((issue, index) => ({ ...issue, symptomId: `symptom-${index}` }));
  const causes: LapCauseTrees = {
    available: true, gameId: "acc", lapId: 101, stintLapIds: [101], unmeasurable: [],
    trees: [{
      id: "entry-understeer:c1", kind: "entry-understeer", symptomIds: ["symptom-0", "symptom-3"], corner: "T1", distanceFrac: 0.1, verdict: "ranked", undecidedBy: [], unavailable: [],
      causes: [{
        id: "front-mechanical", category: "mechanical", score: 1, evidence: [{ id: "symptom", finding: "present", effect: "neutral", values: [{ value: 0.04, unit: "rad", reference: 0.02 }] }],
        change: { component: "Front Anti-Roll Bar", direction: "decrease", intent: { magnitude: "small", scope: "symptom" }, noIntentReason: null, sideEffects: ["slower-steering-response"] },
      }],
    }],
  };
  const { debrief, user } = await openDebrief({ "GET /api/laps/101/issues": issues, "GET /api/laps/101/causes": causes });
  await user.click(await debrief.findByRole("button", { name: "Possible causes: Pressures low all lap" }));
  expect(await debrief.findAllByText("Front too stiff")).toHaveLength(1);
  expect(debrief.queryByRole("button", { name: "Possible causes: Understeer on entry" })).toBeNull();
  await user.click(debrief.getByRole("button", { name: "T1: Understeer on entry" }));
  await user.click(debrief.getByRole("button", { name: "Possible causes: Understeer on entry" }));
  expect(debrief.getAllByText("Gets worse: Steering response")).toHaveLength(2);
  expect(debrief.queryByRole("button", { name: "Preview with Setup Engineer" })).toBeNull();
});

test("pointing at or focusing an issue marks its spot on the map", async () => {
  const { debrief, user } = await openDebrief();
  await debrief.findByTestId("debrief-track-map");
  const active = () => screen.getAllByTestId("debrief-issue-marker").map((marker) => marker.getAttribute("data-active"));
  const issue = debrief.getByRole("button", { name: "T5: Oversteer on mid" });
  expect(active()).toEqual(["false", "false"]);
  await user.hover(issue);
  expect(active()).toEqual(["false", "true"]);
  await user.unhover(issue);
  expect(active()).toEqual(["false", "false"]);
  act(() => issue.focus());
  expect(active()).toEqual(["false", "true"]);
});

test("the map shows the chosen tire value of each wheel under the pointer", async () => {
  const { debrief, user } = await openDebrief();
  const map = await debrief.findByTestId("debrief-track-map");
  const wear = await debrief.findByRole("button", { name: "Wear" });
  expect(wear.getAttribute("aria-pressed")).toBe("false");
  await user.click(wear);
  expect(wear.getAttribute("aria-pressed")).toBe("true");

  const identity = { inverse: () => identity };
  Object.assign(map, { getScreenCTM: () => identity });
  const point = (x: number, y: number) => ({ x, y, matrixTransform: () => ({ x, y }) });
  const realPoint = globalThis.DOMPoint;
  globalThis.DOMPoint = function (x: number, y: number) { return point(x, y); } as unknown as typeof DOMPoint;
  try {
    fireEvent.pointerMove(map, { clientX: 50, clientY: 5 });
  } finally {
    globalThis.DOMPoint = realPoint;
  }
  expect(screen.getByRole("tooltip").textContent).toMatch(/Wear.*FL\d+ %FR\d+ %RL\d+ %RR\d+ %/);
});

test("the debrief of an iRacing session ends with its incidents", async () => {
  const report = { sessionId: 7, coverage: { scope: "recorded-laps", totalLaps: 1, lapsWithCapture: 1, incidentStatus: "available", surfaceStatus: "available", reasons: [] }, observedIncidentPoints: 4, offTrackSpans: 1, observedOffTrackSeconds: 2, longestCleanLapStreak: 1, laps: [], events: [] };
  answerRequests(sessionRoutes(laps, { "GET /api/iracing/sessions/7/incidents": report, "GET /api/laps/101/insights": { insights: [] }, "GET /api/laps/101/issues": [] }));
  await openReview("/iracing/sessions/7/analyse/debrief", { debrief: SessionDebriefRoute }, "iracing");
  const incidents = within(await screen.findByRole("region", { name: "Incident report" }));
  expect((await incidents.findByText("Observed incident points")).nextElementSibling?.textContent).toBe("4");
});

test("the review reads the telemetry of its five fastest valid laps once and no full replay", async () => {
  const six = [106, 105, 104, 103, 102, 101].map((id) => lapMeta(id));
  const { calls, debrief } = await openDebrief({ "GET /api/laps": [...six, lapMeta(107, { lapTime: 60, isValid: false })] });
  await debrief.findByRole("button", { name: "Wear" });
  await waitFor(() => expect(calls.some(({ path }) => path === "/api/laps/101/insights")).toBe(true));
  const reads = calls.filter(({ path }) => path === "/api/laps/aligned-telemetry").map(({ body }) => ({ ...body, ids: (body.ids as number[]).toSorted((a, b) => a - b) }));
  expect(reads).toEqual([{ ids: [101, 102, 103, 104, 105], step: 1 }]);
  expect(calls.filter(({ path }) => /semantic-telemetry|replay-parts/.test(path))).toEqual([]);
});
