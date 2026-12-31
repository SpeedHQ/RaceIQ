import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import type { ExperimentRunView } from "@raceiq/shared/racing/experiments/run";
import { ExperimentList } from "../../ui/tunes/experiment/ExperimentList";
import { experiment } from "../support/experiment-start";
import { openPage } from "../support/setups-page";

afterEach(() => mock.restore());

const RUN: ExperimentRunView = {
  id: 7, revision: 1, experimentId: 5, experimentName: "Front end", gameId: "ac-evo", version: { id: 31, label: "v1", kind: "setup", setupFileName: "Quali.carsetup", bestLapSec: null },
  comparedVersion: null, state: "recording", pauseReason: null, endReason: null, targetLaps: 3, cleanLaps: 0, outing: 1, inPits: null, outings: [], unassignedLapIds: [], lastLap: null, changes: [],
  verdict: null, verdictDeltaSec: null, startedAt: "2026-01-01T00:00:00Z", endedAt: null,
};

test("the list of experiments shows how far the open run is, until the run ends", async () => {
  let run = RUN;
  answerRequests({
    "GET /api/acc/cars": () => [],
    "GET /api/experiments/run": () => ({ run }),
    "GET /api/experiments": () => [experiment()],
    "POST /api/experiments/runs/7/end": () => { run = { ...run, revision: 2, state: "ended", endReason: "driver", endedAt: "2026-01-01T01:00:00Z" }; return { run }; },
  });
  const { user } = await openPage(() => <ExperimentList gameId="ac-evo" onOpen={() => {}} />);
  expect(await screen.findByText("0 of 3 clean laps")).toBeDefined();
  expect(screen.getByRole("heading", { name: "Front end · v1" })).toBeDefined();
  expect(await screen.findAllByText("Finish run: 3 laps left")).not.toHaveLength(0);
  await user.click(screen.getByRole("button", { name: "End run" }));
  await waitFor(() => expect(screen.queryByText("0 of 3 clean laps")).toBeNull());
  expect(screen.queryByText(/^Finish run/)).toBeNull();
});
