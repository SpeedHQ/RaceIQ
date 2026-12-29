import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { useState } from "react";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import type { Experiment, ExperimentVersion } from "../../contracts";
import { useStartExperimentRun } from "../../ui/queries/experiments";
import { RunPanel } from "../../ui/tunes/run/RunPanel";
import { experiment, version } from "../support/experiment-start";
import { openPage } from "../support/setups-page";

afterEach(() => mock.restore());

const RUN: ExperimentRunView = {
  id: 7, revision: 1, experimentId: 5, experimentName: "Front end", gameId: "ac-evo", version: { id: 31, label: "v1", kind: "setup", setupFileName: "Quali.carsetup", bestLapSec: null },
  comparedVersion: null, state: "waiting-setup", pauseReason: null, endReason: null, targetLaps: 3, cleanLaps: 0, unassignedLapIds: [], lastLap: null, changes: [],
  verdict: null, verdictDeltaSec: null, startedAt: "2026-01-01T00:00:00Z", endedAt: null,
};

/** One run at a time, kept like the server keeps it. */
function runServer(run: ExperimentRunView | null = null) {
  const server = { run, calls: [] as ReturnType<typeof answerRequests> };
  const change = (next: Partial<ExperimentRunView>) => () => {
    server.run = { ...server.run!, ...next, revision: server.run!.revision + 1 };
    return { run: server.run };
  };
  server.calls = answerRequests({
    "GET /api/experiments/run": () => ({ run: server.run }),
    "POST /api/experiments/5/runs": ({ body }) => { server.run = { ...RUN, id: (server.run?.id ?? 6) + 1, targetLaps: body!.targetLaps }; return { run: server.run }; },
    "POST /api/experiments/runs/7/confirm-setup": change({ state: "recording" }),
    "POST /api/experiments/runs/7/end": change({ state: "ended", endReason: "driver", endedAt: "2026-01-01T01:00:00Z" }),
  });
  return server;
}

function openPanel({ of = experiment(), head = version(), base = true, opened = [] }: { of?: Experiment; head?: ExperimentVersion | null; base?: boolean; opened?: unknown[] } = {}) {
  return openPage(() => {
    const [hasBase, setHasBase] = useState(base);
    return (
      <>
        <button type="button" onClick={() => setHasBase(true)}>Add base</button>
        <RunPanel experiment={of} head={head} estimatedLapSec={null} awaitingBase={!hasBase} hasBase={hasBase} start={useStartExperimentRun()} onReview={() => {}} onNextChange={() => {}} onOpenExperiment={(...target) => opened.push(target)} />
      </>
    );
  });
}

const press = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const heading = (name: string) => screen.findByRole("heading", { name });

test("a run starts from the keyboard, survives leaving the page, and makes room for another", async () => {
  const server = runServer();
  const first = await openPanel({ base: false });
  expect(screen.queryByRole("button", { name: "Start run" })).toBeNull();
  await first.user.click(press("Add base"));
  await waitFor(() => expect(document.activeElement).toBe(press("Start run")));
  expect(screen.getByText("Testing v1: Quali.carsetup")).toBeDefined();
  await first.user.keyboard("{Enter}");
  await heading("Load v1 in the garage: Quali.carsetup");
  await first.user.click(press("I've loaded it"));
  await heading("v1 · 0 of 3 clean laps");
  first.unmount();

  const { user } = await openPanel();
  await heading("v1 · 0 of 3 clean laps");
  await user.click(press("End run"));
  await heading("Clean laps recorded: 0");
  await user.click(press("Start another run"));
  await user.click(press("Start run"));
  await heading("Load v1 in the garage: Quali.carsetup");
  expect(server.calls.filter(({ method }) => method === "POST").map(({ path }) => path.replace("/api/experiments/", ""))).toEqual(["5/runs", "runs/7/confirm-setup", "runs/7/end", "5/runs"]);
});

test("a run without a base says its laps stay unassigned", async () => {
  runServer({ ...RUN, version: null, state: "recording" });
  await openPanel({ head: null, base: false });
  expect(await screen.findByText("No setup yet. Your laps stay unassigned until you add a base.")).toBeDefined();
  expect(press("End run").disabled).toBe(false);
});

for (const gameId of ["acc", "f1-2025"] as const) {
  test(`an open ${gameId} run is named in another experiment, which leads to it`, async () => {
    const opened: unknown[] = [];
    const server = runServer({ ...RUN, experimentId: 2, experimentName: "Other car", gameId });
    const { user } = await openPanel({ opened });
    expect(await screen.findByText("Other car already has a run open. End it before you start this one.")).toBeDefined();
    await user.click(press("Open Other car"));
    expect(opened).toEqual([[gameId, 2]]);
    expect(server.calls.every(({ method }) => method === "GET")).toBe(true);
  });
}
