import { act, answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { queryKeys } from "@raceiq/client-platform/query/query-keys";
import { DEFAULT_DISPLAY_SETTINGS } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { ExperimentFocus } from "@raceiq/shared/racing/experiments/focus";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import type { LapCauseTrees } from "@raceiq/shared/racing/tuning/causes";
import type { TuneIssue } from "@raceiq/shared/racing/tuning/issues";
import type { Experiment } from "../../contracts";
import { TestReviewPage } from "../../ui/tunes/review/TestReviewPage";
import { openPage } from "../support/setups-page";

initGameAdapters();
afterEach(() => { mock.restore(); });

const CONFIGURED = { ...DEFAULT_DISPLAY_SETTINGS, chatProvider: "openai-compatible" as const, chatModel: "local", localEndpoint: "http://127.0.0.1:9/v1" };
const lap: LapMeta = {
  processing: { state: "ready", stage: null, error: null }, id: 101, sessionId: 7, lapNumber: 4, lapTime: 91, isValid: true, classification: null,
  createdAt: "2026-12-01T12:00:00Z", carId: "1", trackId: "2", gameId: "acc", experimentId: 5,
};
const experiment = (focus: ExperimentFocus): Experiment => ({
  id: 5, seq: 1, gameId: "acc", name: "Wing test", carId: "1", trackId: "2", carName: "Fixture car", trackName: "Fixture Ring", baseSetupPath: null, status: "active", notes: null,
  createdAt: "2026-12-01T12:00:00Z", updatedAt: "2026-12-01T12:00:00Z", headVersionId: null, focus,
});
const issues: TuneIssue[] = [{ kind: "understeer", severity: "warn", corner: "T9", distanceFrac: 0.6, detail: "Understeer on mid", symptomId: "c9:mid:understeer" }];
const causes: LapCauseTrees = {
  available: true, gameId: "acc", lapId: 101, stintLapIds: [101], unmeasurable: [],
  trees: [{
    id: "mid-understeer:c9", kind: "mid-understeer", symptomIds: ["c9:mid:understeer"], corner: "T9", distanceFrac: 0.6, verdict: "ranked", undecidedBy: [], unavailable: [],
    causes: [{
      id: "aero-balance-rearward", category: "aero", score: 1, evidence: [{ id: "speed-spread", finding: "fast-only", effect: "supports", values: [{ value: 1, unit: "fraction", reference: 0 }] }],
      change: { component: "Rear Wing", direction: "decrease", intent: { magnitude: "small", scope: "symptom" }, noIntentReason: null, sideEffects: ["less-high-speed-stability"] },
    }],
  }],
};

async function openCauses(focus: ExperimentFocus, settings: object) {
  const calls = answerRequests({
    "GET /api/experiments/5": experiment(focus), "GET /api/experiments/5/versions": [], "GET /api/laps": [lap],
    "GET /api/laps/101/issues": issues, "GET /api/laps/101/causes": causes,
    "GET /api/experiments/5/chat": { messages: [] },
    "GET /api/chats/tune-session-5/generations": { activeThreadId: "tune-session-5", generations: [{ threadId: "tune-session-5", generation: 1, active: true }] },
  });
  const page = await openPage(() => <TestReviewPage gameId="acc" experimentId={5} lapIds={[101]} />, "/?view=issues&lap=101");
  act(() => { page.queryClient.setQueryData(queryKeys.settings, settings); });
  await page.user.click(await screen.findByRole("button", { name: "Possible causes: Understeer on mid" }));
  await screen.findByText("Gets worse: High-speed stability");
  return { ...page, sent: () => calls.filter(({ path, method }) => method === "POST" && path === "/api/experiments/5/chat") };
}

const previewButton = () => screen.queryByRole("button", { name: "Preview with Setup Engineer" });

test("a cause hands its change to the Setup Engineer as an unsent request for a preview", async () => {
  const { user, sent } = await openCauses("car", CONFIGURED);
  await user.click(previewButton()!);
  const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
  await waitFor(() => expect(box.value).toBe("Can you preview this change: Rear Wing, decrease, small? Reason: Aero balance too far rearward (T9). Tell me what gets worse."));
  expect(sent()).toEqual([]);
});

test("causes stay read-only without a configured chat, and while the driver coach has the chat", async () => {
  const unconfigured = await openCauses("car", DEFAULT_DISPLAY_SETTINGS);
  expect(previewButton()).toBeNull();
  unconfigured.unmount();
  await openCauses("driver", CONFIGURED);
  expect(previewButton()).toBeNull();
});
