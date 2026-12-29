import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import type { CauseEvidence, LapCauseTrees, SymptomCauseTree } from "@raceiq/shared/racing/tuning/causes";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { PreviewChange } from "../../ui/causes/CauseTree";
import { IssuesView } from "../../ui/IssuesView";
import { useSessionReview } from "../../ui/SessionReviewLayout";
import { useFocusLapDetail } from "../../ui/useFocusLapDetail";
import { lapMeta, openReview, sessionRoutes } from "../support/review-page";

afterEach(() => { mock.restore(); });

const fastOnly = (effect: CauseEvidence["effect"]): CauseEvidence => ({ id: "speed-spread", finding: "fast-only", effect, values: [{ value: 1, unit: "fraction", reference: 0 }] });
const understeer: SymptomCauseTree = {
  id: "mid-understeer:c9", kind: "mid-understeer", symptomIds: ["c9:mid:understeer"], corner: "T9", distanceFrac: 0.6, verdict: "ranked",
  causes: [
    {
      id: "aero-balance-rearward", category: "aero", score: 1, evidence: [fastOnly("supports")],
      change: { component: "Rear Wing", direction: "decrease", intent: { magnitude: "small", scope: "symptom" }, noIntentReason: null, sideEffects: ["less-high-speed-stability"] },
    },
    {
      id: "front-mechanical", category: "mechanical", score: -1, evidence: [fastOnly("contradicts")],
      change: { component: "Front Anti-Roll Bar", direction: "decrease", intent: null, noIntentReason: "not-proposed", sideEffects: ["slower-steering-response"] },
    },
  ],
  undecidedBy: [{ id: "stint-spread", reason: "not-enough-laps" }],
  unavailable: [],
};
const oversteer: SymptomCauseTree = {
  id: "exit-oversteer:c9", kind: "exit-oversteer", symptomIds: ["c9:exit:oversteer"], corner: "T9", distanceFrac: 0.6, verdict: "inconclusive",
  causes: [
    { id: "driver-throttle", category: "driver", score: 0, evidence: [{ id: "throttle-rate", finding: "high", effect: "neutral", values: [{ value: 0.18, unit: "seconds", reference: 0.3 }] }] },
    {
      id: "tyre-overheating", category: "tyre", score: 0, evidence: [{ id: "axle-temperature", finding: "hot", effect: "neutral", values: [{ value: 104, unit: "celsius", reference: 95 }] }],
      change: { component: null, direction: null, intent: null, noIntentReason: "game-not-supported", sideEffects: [] },
    },
  ],
  undecidedBy: [{ id: "speed-spread", reason: "not-enough-corners" }],
  unavailable: [{ id: "hybrid-rear-regen", missing: "regen-power" }],
};
const CAUSES: LapCauseTrees = { available: true, gameId: "acc", lapId: 101, stintLapIds: [101], trees: [oversteer, understeer], unmeasurable: ["energy-shortfall"] };
const ISSUES: TuneIssue[] = [
  { kind: "understeer", severity: "warn", corner: "T9", distanceFrac: 0.6, detail: "Understeer on mid", symptomId: "c9:mid:understeer" },
  { kind: "oversteer", severity: "warn", corner: "T9", distanceFrac: 0.6, detail: "Oversteer on exit", symptomId: "c9:exit:oversteer" },
  { kind: "bottoming", severity: "info", corner: "T2", distanceFrac: 0.2, detail: "Bottoming from an older lap" },
];

async function openIssues(answers: Record<string, unknown> = {}, laps = [lapMeta(101)]) {
  const previews: PreviewChange[] = [];
  const calls = answerRequests(sessionRoutes(laps, { "GET /api/laps/101/issues": ISSUES, "GET /api/laps/101/causes": CAUSES, ...answers }));
  const page = await openReview("/acc/sessions/7/analyse/debrief", {
    debrief: function Issues() {
      return <IssuesView detail={useFocusLapDetail(useSessionReview().review)} onPreviewChange={(change) => previews.push(change)} />;
    },
  });
  const causeRequests = () => calls.filter(({ path }) => path.endsWith("/causes")).map(({ path }) => path);
  return { ...page, previews, causeRequests };
}

const toggle = (detail: string) => screen.findByRole("button", { name: `Possible causes: ${detail}` });

test("ranked causes show their evidence and what gets worse before the preview button hands the change over", async () => {
  const { user, previews, causeRequests } = await openIssues();
  await toggle("Understeer on mid");
  expect(causeRequests()).toEqual([]);
  await user.click(await toggle("Understeer on mid"));
  const causes = within((await screen.findByText("Aero balance too far rearward")).closest("ol")!);
  const [aero, mechanical] = causes.getAllByRole("listitem").filter((item) => item.parentElement!.tagName === "OL");
  expect(aero!.textContent).toContain("1Aero balance too far rearwardAero");
  expect(aero!.textContent).toContain("Supports · Fast or slow corners: Only in fast corners, 100% (compared with 0%)");
  expect(aero!.textContent).toContain("Change: Rear Wing, decrease (small)");
  expect(mechanical!.textContent).toContain("2Front too stiffMechanical");
  expect(mechanical!.textContent).toContain("Speaks against · Fast or slow corners");
  expect(mechanical!.textContent).toContain("Change: Front Anti-Roll Bar, decrease");
  expect(mechanical!.textContent).toContain("The tune engine does not propose this change on this lap.");
  expect(within(mechanical!).queryByRole("button")).toBeNull();

  const preview = within(aero!).getByRole("button", { name: "Preview with Setup Engineer" });
  const warning = within(aero!).getByText("Gets worse: High-speed stability");
  expect(warning.compareDocumentPosition(preview) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  await user.click(preview);
  expect(previews).toEqual([{ component: "Rear Wing", direction: "decrease", magnitude: "small", cause: "Aero balance too far rearward", place: "T9" }]);
});

test("two issues in one corner open their own tree and share one request", async () => {
  const { user, causeRequests } = await openIssues();
  await user.click(await toggle("Oversteer on exit"));
  expect(await screen.findByText("Not enough evidence to distinguish")).toBeDefined();
  expect(screen.queryByText("Aero balance too far rearward")).toBeNull();
  await user.click(await toggle("Understeer on mid"));
  expect(await screen.findByText("Aero balance too far rearward")).toBeDefined();
  expect(screen.getByText("Not enough evidence to distinguish")).toBeDefined();
  expect(causeRequests()).toEqual(["/api/laps/101/causes"]);
  expect(screen.queryByRole("button", { name: "Possible causes: Bottoming from an older lap" })).toBeNull();
});

test("an inconclusive tree has no order, names what is missing, and offers no change for driving", async () => {
  const { user } = await openIssues();
  await user.click(await toggle("Oversteer on exit"));
  const driving = (await screen.findByText("Throttle applied too quickly")).closest("li")!;
  expect(driving.parentElement!.tagName).toBe("UL");
  expect(driving.textContent).toBe("Throttle applied too quicklyDrivingThrottle speed: High, 0.18 s (compared with 0.30 s)");
  expect(screen.getByText(/^Still unknown/).parentElement!.textContent).toBe("Still unknown: Fast or slow corners (too few corners to compare)");
  expect(screen.getByText(/^Not available in this game/).parentElement!.textContent).toBe("Not available in this game: Energy recovery slows the rear wheels (Recovery power)");
  expect(screen.getByText("RaceIQ has no tune rules for this game yet.")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Preview with Setup Engineer" })).toBeNull();
});

test("a failed cause request keeps the issues and recovers in place", async () => {
  let failing = true;
  const { user } = await openIssues({ "GET /api/laps/101/causes": () => (failing ? Response.json({ error: "boom" }, { status: 500 }) : CAUSES) });
  await user.click(await toggle("Understeer on mid"));
  const alert = within(await screen.findByRole("alert"));
  expect(screen.getByText("Bottoming from an older lap")).toBeDefined();
  failing = false;
  await user.click(alert.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Aero balance too far rearward")).toBeDefined();
});

test("a lap with too little telemetry and an issue without a tree say so", async () => {
  let causes: LapCauseTrees = { available: false, reason: "not-enough-telemetry" };
  const first = await openIssues({ "GET /api/laps/101/causes": () => causes });
  await first.user.click(await toggle("Understeer on mid"));
  expect(await screen.findByText("This lap has too little telemetry to compare causes.")).toBeDefined();
  first.unmount();
  causes = { ...CAUSES, trees: [] };
  const second = await openIssues({ "GET /api/laps/101/causes": () => causes });
  await second.user.click(await toggle("Understeer on mid"));
  expect(await screen.findByText("No causes to compare for this issue.")).toBeDefined();
});

test("a lap without issues still names the symptoms the game cannot show", async () => {
  const { causeRequests } = await openIssues({ "GET /api/laps/101/issues": [] });
  expect(await screen.findByText("This game does not send the data for: Energy shortfall")).toBeDefined();
  expect(causeRequests()).toEqual(["/api/laps/101/causes"]);
});

test("choosing another lap closes the open causes", async () => {
  const { user, router, causeRequests } = await openIssues({ "GET /api/laps/102/issues": ISSUES }, [lapMeta(101), lapMeta(102)]);
  await user.click(await toggle("Understeer on mid"));
  await screen.findByText("Aero balance too far rearward");
  await router.navigate({ to: "/acc/sessions/7/analyse/debrief", search: { laps: "101,102", primary: 102 } } as never);
  await waitFor(() => expect(screen.queryByText("Aero balance too far rearward")).toBeNull());
  expect((await toggle("Understeer on mid")).getAttribute("aria-expanded")).toBe("false");
  expect(causeRequests()).toEqual(["/api/laps/101/causes"]);
});
