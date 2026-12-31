import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, beforeAll, expect, mock, test } from "bun:test";
import { telemetryStore } from "@raceiq/client-platform/stores/telemetry";
import { initGameAdapters } from "@raceiq/game-catalogs/games/init";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import type { LapMeta } from "@raceiq/shared/racing/sessions/types";
import { applyExperimentRun } from "../../ui/queries/experiments";
import { ExperimentWorkspace } from "../../ui/tunes/ExperimentWorkspace";
import { experiment, startFiles, version } from "../support/experiment-start";
import { openPage } from "../support/setups-page";

beforeAll(() => initGameAdapters());
afterEach(() => {
  mock.restore();
  telemetryStore.actions.setSessionLaps([]);
});

const RUN: ExperimentRunView = {
  id: 7, revision: 1, experimentId: 5, experimentName: "Front end", gameId: "ac-evo", version: { id: 31, label: "v1", kind: "setup", setupFileName: "Quali.carsetup", bestLapSec: null },
  comparedVersion: null, state: "waiting-setup", pauseReason: null, endReason: null, targetLaps: 3, cleanLaps: 0, outing: 1, inPits: null, outings: [], unassignedLapIds: [], lastLap: null, changes: [],
  verdict: null, verdictDeltaSec: null, startedAt: "2026-01-01T00:00:00Z", endedAt: null,
};

const lap = (id: number, experimentOuting: number): LapMeta => ({
  id, sessionId: 1, lapNumber: id, lapTime: 90, isValid: true, classification: "pace", createdAt: `2026-01-01T00:0${id}:00Z`, carId: "f1", trackId: "indy", experimentId: 5, experimentVersionId: 31, experimentOuting, processing: { state: "ready", stage: null, error: null },
});

/** One test at a time, kept like the server keeps it. */
async function openWorkspace({ run = null, laps = [], versions = [version()], headVersionId = 31 }: { run?: ExperimentRunView | null; laps?: LapMeta[]; versions?: ReturnType<typeof version>[]; headVersionId?: number | null } = {}) {
  const server = { run };
  const change = (next: Partial<ExperimentRunView>) => () => {
    server.run = { ...server.run!, ...next, revision: server.run!.revision + 1 };
    return { run: server.run };
  };
  const calls = answerRequests({
    "GET /api/experiments/5": () => experiment({ headVersionId, focus: versions.length ? "car" : "driver" }),
    "GET /api/experiments/5/versions": () => versions,
    "GET /api/experiments/5/lap-metrics": () => [],
    "GET /api/experiments/5/setup-candidates": () => ({ candidates: [] }),
    "GET /api/experiments/5/chat": () => ({ messages: [] }),
    "GET /api/chats/tune-session-5/generations": () => ({ activeThreadId: "tune-session-5", generations: [] }),
    "GET /api/tunes/setup-files": () => startFiles,
    "GET /api/laps": () => laps,
    "GET /api/acc/cars": () => [],
    "GET /api/experiments/run": () => ({ run: server.run }),
    "POST /api/experiments/5/runs": ({ body }) => { server.run = { ...RUN, id: (server.run?.id ?? 6) + 1, targetLaps: body!.targetLaps }; return { run: server.run }; },
    "POST /api/experiments/runs/7/confirm-setup": change({ state: "recording" }),
    "POST /api/experiments/runs/7/end": change({ state: "ended", endReason: "driver", endedAt: "2026-01-01T01:00:00Z" }),
  });
  const page = await openPage(() => <ExperimentWorkspace TrackPanel={() => null} gameId="ac-evo" experimentId={5} />);
  return { ...page, server, posts: () => calls.filter(({ method }) => method === "POST").map(({ path }) => path.replace("/api/experiments/", "")) };
}

const press = (name: string) => screen.findByRole<HTMLButtonElement>("button", { name });
const card = async (name: string) => within(await screen.findByRole("region", { name }));

test("a test starts on the version page, survives leaving it, and makes room for another", async () => {
  const first = await openWorkspace();
  await first.user.click(await press("One lap more"));
  await first.user.click(await press("Start run"));
  await screen.findByRole("heading", { name: "Load v1 in the garage: Quali.carsetup" });
  await first.user.click(await press("I've loaded it"));
  await screen.findByText("Recording run 1");
  await first.user.click(await press("Back to experiment"));
  await first.user.click(await press("Open test"));
  await first.user.click(await press("Finish test"));
  await screen.findByText("Run ended");
  await first.user.click(await press("Start another run"));
  await first.user.click(await press("Start run"));
  await screen.findByRole("heading", { name: "Load v1 in the garage: Quali.carsetup" });
  expect(first.posts()).toEqual(["5/runs", "runs/7/confirm-setup", "runs/7/end", "5/runs"]);
});

test("every run uses the same screen, and laps past the target and the next run appear without a click", async () => {
  const recording: ExperimentRunView = { ...RUN, state: "recording", inPits: false, cleanLaps: 3, outings: [{ number: 1, cleanLaps: 3, lapCount: 3, bestLapSec: 90 }] };
  const { queryClient } = await openWorkspace({ run: recording, laps: [lap(1, 1), lap(2, 1), lap(3, 1), lap(4, 2)] });
  expect(await screen.findByText("3 clean laps, target of 3 reached")).toBeDefined();
  await waitFor(async () => expect((await card("Laps in run 1")).getAllByRole("rowheader")).toHaveLength(3));

  applyExperimentRun(queryClient, { ...recording, revision: 2, inPits: true });
  expect(await screen.findByText("Drive out to start run 2")).toBeDefined();
  expect(await card("Laps in run 1")).toBeDefined();

  applyExperimentRun(queryClient, { ...recording, revision: 3, outing: 2, cleanLaps: 4, outings: [...recording.outings, { number: 2, cleanLaps: 1, lapCount: 1, bestLapSec: 90 }] });
  expect(await screen.findByText("4 clean laps, target of 3 reached")).toBeDefined();
  expect(screen.getByText("Recording run 2")).toBeDefined();
  expect((await card("Laps in run 2")).getAllByRole("rowheader")).toHaveLength(1);
});

test("a test without a base says its laps stay unassigned", async () => {
  await openWorkspace({ run: { ...RUN, version: null, state: "recording" }, versions: [], headVersionId: null });
  expect(await screen.findByText("No setup yet. Your laps stay unassigned until you add a base.")).toBeDefined();
  expect((await press("Finish test")).disabled).toBe(false);
});

test("an open test of another experiment is named and leads to it", async () => {
  const { user, at, posts } = await openWorkspace({ run: { ...RUN, experimentId: 2, experimentName: "Other car", gameId: "f1-2025" } });
  expect(await screen.findByText("Other car already has a run open. End it before you start this one.")).toBeDefined();
  await user.click(await press("Open Other car"));
  await waitFor(() => expect(at()).toMatch(/f125\/experiments\/2$/));
  expect(posts()).toEqual([]);
});
